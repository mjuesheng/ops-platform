/**
 * 测试套页面模块
 */

// 状态
let testSuiteData = [];  // 失败用例全部数据（客户端过滤/排序/分页）
let testSuitePageSize = 20;  // 测试套Tab分页大小
let filterOptions = { versions: [] };

// 失败用例表格 — SmartTable 列配置
const FAIL_COLUMNS = [
    { key: 'pipeline_name', label: '测试套名称', width: '150px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'case_name',     label: '用例名称',   width: '150px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'failure_reason', label: '失败原因',   width: '200px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'failure_count',  label: '失败次数',   width: '80px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'last_occurrence', label: '构建创建时间', width: '150px', sortable: true, filterable: false, filterType: 'text' },
    { key: 'test_result',   label: '测试结果',   width: '100px', sortable: true,  filterable: true,  filterType: 'select',
        getOptions: () => ['auto_successed', 'auto_failed', 'unexecuted', 'running', 'block', 'debug_successed'],
        filterLabels: {
            'auto_successed': '自动化成功',
            'auto_failed': '自动化失败',
            'unexecuted': '未执行',
            'running': '执行中',
            'block': '阻塞',
            'debug_successed': '调试成功'
        } },
    { key: 'failure_type',  label: '失败分类',   width: '100px', sortable: true,  filterable: true,  filterType: 'select',
        getOptions: () => ['待确认', '缺少环境', '基础设施', '环境故障', '自动化问题', '产品bug', '测试设计', '产品变更'] },
    { key: 'handle_result', label: '处理结果',   width: '120px', sortable: true,  filterable: true,  filterType: 'select',
        getOptions: () => ['unhandle', 'handling', 'waiting_bug_to_fixed', 'waiting_resource', 'waiting_others_to_fixed', 'rerun_for_local', 'rerun_for_ci', 'unmodified_and_local_rerun_passed', 'unmodified_and_ci_rerun_passed', 'modified_and_local_rerun_passed', 'modified_and_ci_rerun_passed', 'manual_passed', 'delete_case', 'waiting_modify'],
        filterLabels: {
            'unhandle': '未处理',
            'handling': '处理中',
            'waiting_bug_to_fixed': '等待bug解决',
            'waiting_resource': '等待资源',
            'waiting_others_to_fixed': '等待他人解决',
            'rerun_for_local': '本地重跑中',
            'rerun_for_ci': 'CI重跑中',
            'unmodified_and_local_rerun_passed': '未修改&本地重跑通过',
            'unmodified_and_ci_rerun_passed': '未修改&CI重跑通过',
            'modified_and_local_rerun_passed': '修改&本地重跑通过',
            'modified_and_ci_rerun_passed': '修改&CI重跑通过',
            'manual_passed': '人工执行通过',
            'delete_case': '删除用例',
            'waiting_modify': '等待测试设计修改'
        } },
    { key: 'result_desc',   label: '备注',       width: '150px', sortable: false, filterable: false, filterType: 'text' },
    { key: 'actions',       label: '操作',       width: '120px', sortable: false, filterable: false, filterType: 'text' }
];
const FAIL_COLUMNS_DEFAULT = ['pipeline_name','case_name','failure_reason','failure_count','last_occurrence','test_result','failure_type','handle_result','result_desc','actions'];
let failSmartTable = null;
let failBatchMode = false;            // 失败分析 tab 批量分类模式
let failBatchSelectedRows = [];       // 选中的失败用例行（含 failure_reason 等字段）

// Tab切换状态
let testSuiteCurrentTab = 'suite';
let testSuiteManagementView = 'suite';
let testSuiteAnalysisView = 'failure';

// 用例环境Tab状态
let testSuiteEnvData = [];  // 全部数据（客户端过滤/排序/分页）

// 用例环境表格 — SmartTable 列配置
const ENV_FAIL_COLUMNS = [
    { key: 'case_name',    label: '用例名称',     width: '150px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'pipeline_name', label: '流水线名称',   width: '150px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'env_list',     label: '已跑过的环境', width: '200px', sortable: false, filterable: true,  filterType: 'text' },
    { key: 'has_success',  label: '是否有成功',   width: '80px',  sortable: true,  filterable: true,  filterType: 'select',
        getValue: r => r.has_success === 1 ? '有成功' : '无成功',
        getOptions: () => ['有成功', '无成功']
    },
    { key: 'total_runs',   label: '总执行次数',   width: '80px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'pass_count',   label: '成功次数',     width: '80px',  sortable: true,  filterable: false, filterType: 'text' }
];
const ENV_FAIL_COLUMNS_DEFAULT = ['case_name','pipeline_name','env_list','has_success','total_runs','pass_count'];
let envFailSmartTable = null;

// 测试套Tab状态
let testSuiteSuiteData = [];
let testSuiteSuitePage = 1;
let testSuiteSuiteTotal = 0;
let testSuiteSuiteAllData = [];  // 全部数据缓存
let testSuitePipelineRequest = null;
  // 防抖定时器

// 流水线配置Tab状态
let pipelineConfigTimer = null;

// 流水线配置管理表（非SmartTable版本，保留分页API）
const CONFIG_COLUMNS = [
    { key: 'pipeline_name', label: '流水线名',  sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'env_ips',       label: '环境IP',    sortable: false, filterable: false, filterType: 'text' },
    { key: 'catalog',       label: '目录',      sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'version',       label: '版本',      sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'description',   label: '描述',      sortable: false, filterable: false, filterType: 'text' },
    { key: 'is_active',     label: '状态',      sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'sync_time',     label: '同步时间',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'actions',       label: '操作',      sortable: false, filterable: false, filterType: 'text' }
];
let configSmartTable = null;

// 环境流水线Tab状态
let envPipelineAllData = [];  // 全部数据缓存（客户端过滤/排序/分页）


// 流水线表格列配置 — SmartTable 格式
const SUITE_SMART_TABLE_COLUMNS = [
    { key: 'name', label: '测试套名称', width: '500px', sortable: true, filterable: true },
    { key: 'version', label: '版本', width: '90px', sortable: true, filterable: true },
    { key: 'timed_tasks', label: '定时任务', width: '250px', sortable: false, filterable: true, filterType: 'text',
        getValue: s => {
            // 列筛选匹配源：所有 timed_tasks 的 ENV_VERSION 拼接（兼容子串匹配）
            const ips = getPipelineEnvIps(s);
            return Array.from(ips).join(' ');
        },
    },
    { key: 'env_version', label: '环境', width: '280px', sortable: true, filterable: true, filterType: 'text',
        getValue: s => s.env_version ? s.env_version.split(/[,\s]+/).filter(p => /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p)).join(',') : '-',
    },
    { key: 'actions', label: '操作', width: '350px', sortable: false, filterable: false },
    { key: 'suite_type', label: '类型', width: '90px', sortable: true, filterable: true,
        getValue: s => getTypeName(s.suite_type),
        getOptions: () => ['稳定性', '可靠性', '性能'],
        filterLabels: { '稳定性': '稳定性', '可靠性': '可靠性', '性能': '性能' }
    },
    { key: 'status', label: '状态', width: '80px', sortable: true, filterable: true,
        getOptions: () => ['执行中', '已完成', '失败', '中断', '待执行']
    },
    { key: 'tester', label: '责任人', width: '280px', sortable: true, filterable: true },
    { key: 'config_type', label: '流水線类型', width: '110px', sortable: true, filterable: true },
    { key: 'is_active', label: '启用', width: '60px', sortable: true, filterable: true,
        getValue: s => s.is_active ? '启用' : '禁用',
        getOptions: () => ['启用', '禁用']
    },
    { key: 'ecloud_branch', label: 'ecloud分支', width: '220px', sortable: true, filterable: true },
    { key: 'testclaw_branch', label: 'testclaw分支', width: '200px', sortable: true, filterable: true },
    { key: 'testclaw_product_branch', label: '产品仓库分支', width: '150px', sortable: true, filterable: true },
    { key: 'testclaw_product_url', label: '产品仓库地址', width: '250px', sortable: true, filterable: true },
    { key: 'git_repo', label: '测试框架', width: '250px', sortable: true, filterable: true },
    { key: 'epoch_branch', label: 'epoch分支', width: '90px', sortable: true, filterable: true },
    { key: 'concurrency', label: '并发数', width: '70px', sortable: true, filterable: false },
    { key: 'xdist', label: 'xdist', width: '100px', sortable: true, filterable: false },
    { key: 'run_set', label: '运行集合', width: '80px', sortable: true, filterable: false },
    { key: 'config_catalog', label: '用例目录', width: '320px', sortable: true, filterable: true },
    { key: 'config_cpu_type', label: 'CPU类型', width: '80px', sortable: true, filterable: true },
    { key: 'config_tlx_tag', label: 'TL级别', width: '80px', sortable: true, filterable: true },
    { key: 'progress', label: '进度', width: '70px', sortable: true, filterable: false },
    { key: 'last_execution_time', label: '最近执行时间', width: '160px', sortable: true, filterable: false },
    { key: 'issue_count', label: '问题数', width: '70px', sortable: true, filterable: false },
];

// SmartTable 实例
let suiteSmartTable = null;

// 批量编辑状态
let batchMode = false;
let batchSelectedIds = [];

// 测试场景Tab状态
let testScenesData = [];
let sceneFilterId = ''; // 流水线tab的场景筛选
let failSceneFilterId = ''; // 失败分析tab的场景筛选
let failGroupSimilar = true; // 失败分析tab的「相似原因分组」开关（默认开启）
 // 失败分析tab被场景筛选后的数据（null表示未筛选）
let failViewMode = 'list'; // 失败分析tab的视图模式：list（按用例列表）/ similar（按相似原因）
let failSimilarList = []; // 「按相似原因」左侧聚合列表
let failSimilarSelectedIdx = -1; // 当前选中的左侧 index
let failSimilarKeyword = ''; // 左侧关键字过滤
let _failSimilarKeywordTimer = null;
let failDateRange = 'all'; // 失败分析tab的时间范围筛选：all/today/yesterday/7d

/**
 * 构建场景筛选项HTML
 * @param {string} selectId select 元素 id
 * @param {string} onchangeFn onchange 调用的函数名
 * @param {string} currentId 当前选中的场景 id（用于回显）
 */
function buildSceneFilterHtml(selectId = 'suite-scene-filter', onchangeFn = 'onSuiteSceneFilterChange', currentId = '') {
    const options = testScenesData.map(s =>
        `<option value="${s.id}"${String(s.id) === String(currentId) ? ' selected' : ''}>${s.name}</option>`
    ).join('');
    return `<select id="${selectId}" aria-label="测试场景" onchange="${onchangeFn}(this.value)"
        style="padding:5px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px;cursor:pointer;max-width:160px">
        <option value=""${!currentId ? ' selected' : ''}>全部场景</option>${options}
    </select>`;
}

/**
 * 提取流水线的环境 IP，供环境视角和定时任务列筛选使用。
 */
function getPipelineEnvIps(suite) {
    const ips = new Set();
    const tasks = Array.isArray(suite.timed_tasks) ? suite.timed_tasks : [];
    for (const t of tasks) {
        const vars = Array.isArray(t?.variables) ? t.variables : [];
        const envVar = vars.find(v => v?.name === 'ENV_VERSION');
        if (envVar && envVar.value) {
            String(envVar.value).split(/[,\s]+/).forEach(p => {
                if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p)) ips.add(p);
            });
        }
    }
    if (ips.size === 0 && typeof suite.env_version === 'string') {
        suite.env_version.split(/[,\s]+/).forEach(p => {
            if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p)) ips.add(p);
        });
    }
    return ips;
}

/**
 * 应用流水线 tab 的所有筛选（场景 + 列内筛选）
 */
function applySuiteFilters() {
    if (!suiteSmartTable) return;
    // 设置源数据（全量）用于列筛选选项计算，避免 setData(filtered) 后选项缩减
    suiteSmartTable.setSourceData(testSuiteSuiteAllData);
    let data = testSuiteSuiteAllData;
    if (sceneFilterId) {
        const scene = testScenesData.find(s => String(s.id) === String(sceneFilterId));
        if (!scene || !scene.pipelines || scene.pipelines.length === 0) {
            suiteSmartTable.setData([]);
            return;
        }
        const pipelineIds = new Set(scene.pipelines.map(p => p.pipeline_id));
        data = data.filter(row => pipelineIds.has(row.pipeline_id));
    }
    suiteSmartTable.setData(data);
}

/**
 * 流水线tab场景筛选变化
 */
function onSuiteSceneFilterChange(sceneId) {
    sceneFilterId = sceneId;
    // 更新 filterBarHtml 带新 currentId，避免 render 后 select 被重置回默认值
    if (suiteSmartTable) {
        suiteSmartTable.filterBarHtml = buildSuiteFilterBarHtml();
    }
    applySuiteFilters();
}

/**
 * 构建流水线 tab 的完整筛选栏 HTML（场景下拉 + 批量操作按钮）
 *
 * 批量相关的入口都集中在这里，和场景筛选一行，语义都是"对当前列表做什么"：
 * - 未进入批量：批量编辑（进入勾选模式，勾完才能批量操作）
 * - 已进入批量：批量操作（打开动作菜单）/ 退出批量 / 已选数量
 * - 批量改环境：独立入口，可直接作用于「所有流水线」或弹窗内勾选的行
 */
function buildSuiteFilterBarHtml() {
    const sceneDropdown = buildSceneFilterHtml('suite-scene-filter', 'onSuiteSceneFilterChange', sceneFilterId);
    const batchButtons = batchMode
        ? `<dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="批量操作"></dfx-button>
           <dfx-button onclick="showBatchEnvModal()" data-kind="default" data-label="批量改环境"></dfx-button>
           <dfx-button onclick="exitBatchMode()" data-kind="default" data-label="退出批量"></dfx-button>
           <span id="batch-selected-count" style="color:var(--t2);font-size:12px">已选 0</span>`
        : `<button class="btn btn-secondary" id="batch-edit-btn" onclick="toggleBatchMode(event)" style="padding:5px 10px;font-size:12px;margin-left:4px">批量编辑</button>
           <button class="btn btn-secondary" onclick="showBatchEnvModal()" style="padding:5px 10px;font-size:12px;margin-left:4px">批量改环境</button>`;
    return sceneDropdown + batchButtons;
}

/**
 * 失败分析tab场景筛选变化
 */
function onFailSceneFilterChange(sceneId) {
    failSceneFilterId = sceneId;
    // 更新 filterBarHtml 带新 currentId，避免 render 后 select 被重置回默认值
    if (failSmartTable) {
        failSmartTable.filterBarHtml = buildFailFilterBarHtml();
        failSmartTable.currentPage = 1;
        failSmartTable._triggerServerLoad();   // 服务端分页：让后端按 scene_id 重新过滤
    }
}

/**
 * 构建失败分析 tab 筛选栏 HTML（根据 batchMode 切换按钮组）
 */
function buildFailFilterBarHtml() {
    const sceneFilter = buildSceneFilterHtml('fail-scene-filter', 'onFailSceneFilterChange', failSceneFilterId);
    const groupSimilarCheckbox = `<label style="display:inline-flex;align-items:center;gap:4px;margin-left:8px;font-size:12px;color:var(--t2);cursor:pointer" title="把 IP/UUID/数字/时间戳替换为占位符后归并相同失败原因">
        <input type="checkbox" id="fail-group-similar" onchange="onFailGroupSimilarChange(this.checked)" ${failGroupSimilar ? 'checked' : ''} style="cursor:pointer">
        相似原因分组
    </label>`;
    if (!failBatchMode) {
        return sceneFilter + groupSimilarCheckbox + `<button class="btn btn-secondary" onclick="enterFailBatchMode()" style="padding:5px 10px;font-size:12px;margin-left:4px">批量分类</button>`;
    }
    return sceneFilter + groupSimilarCheckbox + `<dfx-button onclick="openBatchClassifyModal()" data-kind="primary" data-label="批量分类"></dfx-button>
        <dfx-button onclick="exitFailBatchMode()" data-kind="default" data-label="退出批量"></dfx-button>
        <span id="fail-batch-selected-count" style="color:var(--t2);font-size:12px">已选 0</span>`;
}

/**
 * 失败分析「相似原因分组」开关变化
 */
function onFailGroupSimilarChange(checked) {
    failGroupSimilar = !!checked;
    if (failSmartTable) {
        // 重置到第一页并重新拉取
        failSmartTable.currentPage = 1;
        if (typeof failSmartTable._triggerServerLoad === 'function') {
            failSmartTable._triggerServerLoad();
        } else {
            failSmartTable.render();
        }
    }
}

/**
 * 进入失败分析批量分类模式：显示复选框，按钮组切换
 */
function enterFailBatchMode() {
    failBatchMode = true;
    failBatchSelectedRows = [];
    if (failSmartTable) {
        failSmartTable.filterBarHtml = buildFailFilterBarHtml();
        failSmartTable.render();
    }
}

/**
 * 退出失败分析批量分类模式
 */
function exitFailBatchMode() {
    failBatchMode = false;
    failBatchSelectedRows = [];
    if (failSmartTable) {
        failSmartTable.filterBarHtml = buildFailFilterBarHtml();
        failSmartTable.render();
    }
}

/**
 * 复选框勾选回调
 */
function onFailBatchRowCheck(cb) {
    const rowId = parseInt(cb.getAttribute('data-row-id'));
    const row = testSuiteData.find(r => r.id === rowId);
    if (!row) return;
    if (cb.checked) {
        if (!failBatchSelectedRows.some(r => r.id === rowId)) {
            failBatchSelectedRows.push(row);
        }
    } else {
        failBatchSelectedRows = failBatchSelectedRows.filter(r => r.id !== rowId);
    }
    updateFailBatchSelectedCount();
}

/**
 * 更新已选数量显示
 */
function updateFailBatchSelectedCount() {
    const el = document.getElementById('fail-batch-selected-count');
    if (el) {
        const reasonCount = new Set(failBatchSelectedRows.map(r => r.failure_reason)).size;
        el.textContent = `已选 ${failBatchSelectedRows.length}（${reasonCount} 种失败原因）`;
    }
}

/**
 * 刷新失败分析tab的场景筛选下拉框（场景数据更新后调用）
 */
function refreshFailSceneFilter() {
    if (!failSmartTable) return;
    failSmartTable.filterBarHtml = buildFailFilterBarHtml();
    failSmartTable.render();
}

/**
 * Tab切换
 */
function switchPipelineWorkspace(workspace) {
    if (workspace === 'management') return testSuiteSwitchTab(testSuiteManagementView);
    if (workspace === 'analysis') return testSuiteSwitchTab(testSuiteAnalysisView);
    return testSuiteSwitchTab('scene');
}

function testSuiteSwitchTab(tab) {
    if (tab === 'env-pipeline') {
        document.getElementById('pipeline-overview-details').open = true;
        tab = 'suite';
    }

    let workspace = 'management';
    if (tab === 'failure' || tab === 'env') {
        workspace = 'analysis';
        testSuiteAnalysisView = tab;
    } else if (tab === 'scene') {
        workspace = 'scene';
    } else {
        tab = tab === 'env-pipeline-matrix' ? tab : 'suite';
        testSuiteManagementView = tab;
    }

    if (batchMode && testSuiteCurrentTab !== tab) exitBatchMode();
    testSuiteCurrentTab = tab;

    const page = document.getElementById('page-test-suite');
    page.querySelectorAll('[data-pipeline-workspace]').forEach(button => {
        const active = button.dataset.pipelineWorkspace === workspace;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    const activeViews = [testSuiteManagementView, testSuiteAnalysisView];
    page.querySelectorAll('[data-pipeline-view]').forEach(button => {
        button.setAttribute('aria-pressed', String(activeViews.includes(button.dataset.pipelineView)));
    });
    document.getElementById('pipeline-management-workspace').hidden = workspace !== 'management';
    document.getElementById('pipeline-analysis-workspace').hidden = workspace !== 'analysis';
    page.querySelectorAll('.tab-content').forEach(panel => {
        panel.classList.toggle('active', panel.id === `test-suite-tab-${tab}`);
    });
    return loadPipelineView(tab);
}

function loadPipelineView(tab, refresh = false) {
    if (tab === 'failure') return Promise.all([loadFailOverview(), loadTestSuiteData()]);
    if (tab === 'env') return loadTestSuiteEnvData();
    if (tab === 'env-pipeline-matrix') return loadPipelineEnvironmentViews(refresh);
    if (tab === 'scene') return loadTestScenes();
    return loadTestSuiteSuiteData(1, refresh);
}

/**
 * 初始化页面
 */
function initTestSuitePage() {
    exitBatchMode();
    loadFilterOptions();
    const params = getPageParams('test-suite');
    testSuiteSwitchTab(params.tab || (params.env ? 'suite' : testSuiteCurrentTab));
    // 带环境参数进来时复用表格「环境」列筛选，不再维护一套独立的下拉筛选状态
    if (typeof params.env === 'string' && params.env) filterSuiteByEnv(params.env);
    if (testSuiteCurrentTab !== 'scene') loadTestScenes();
}

/**
 * 销毁页面
 */
function destroyTestSuitePage() {
    // 清理定时器等
}

/**
 * 加载筛选选项
 */
async function loadFilterOptions() {
    try {
        const result = await api.getFilterOptions();
        if (result.data) {
            filterOptions = result.data;
        }
    } catch (e) {
        console.error('加载筛选选项失败:', e);
    }
}

/**
 * 加载失败分析顶部总览卡片
 * 4 个卡片：失败总数 / 待分类占比 / Top1 失败流水线 / Top1 失败类型
 */
async function loadFailOverview() {
    const container = document.getElementById('fail-overview-cards');
    if (!container) return;
    container.innerHTML = '<div class="fail-card loading">加载中...</div>'.repeat(4);
    try {
        const r = await fetch('/api/failures/overview').then(r => r.json());
        const fmt = n => (n || 0).toLocaleString();
        const pct = r.unclassified_pct || 0;
        const unclassifiedColor = pct > 30 ? 'var(--r)' : pct > 10 ? 'var(--y)' : 'var(--g)';
        container.innerHTML = `
            <div class="fail-card">
                <div class="fail-card-label">失败总数</div>
                <div class="fail-card-value">${fmt(r.total)}</div>
                <div class="fail-card-sub">已挂 Issue ${fmt(r.issue_linked_count)} 条</div>
            </div>
            <div class="fail-card">
                <div class="fail-card-label">待分类</div>
                <div class="fail-card-value" style="color:${unclassifiedColor}">${fmt(r.unclassified_count)}</div>
                <div class="fail-card-sub" style="color:${unclassifiedColor}">占比 ${pct}%</div>
            </div>
            <div class="fail-card">
                <div class="fail-card-label">Top1 失败流水线</div>
                <div class="fail-card-value fail-card-value-sm" title="${escapeHtml(r.top_pipeline.name)}">${escapeHtml(r.top_pipeline.name)}</div>
                <div class="fail-card-sub">${fmt(r.top_pipeline.count)} 次失败</div>
            </div>
            <div class="fail-card">
                <div class="fail-card-label">Top1 失败类型</div>
                <div class="fail-card-value fail-card-value-sm" title="${escapeHtml(r.top_failure_type.name)}">${escapeHtml(r.top_failure_type.name)}</div>
                <div class="fail-card-sub">${fmt(r.top_failure_type.count)} 次失败</div>
            </div>
        `;
    } catch (e) {
        console.error('[失败总览] 加载失败:', e);
        container.innerHTML = '<div class="fail-card fail-card-error">总览加载失败</div>';
    }
}

/**
 * 加载失败用例全部数据（客户端过滤/排序/分页）
 */
async function loadTestSuiteData() {
    const container = document.getElementById('test-suite-table-container');
    if (!container) return;

    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        // 服务端分页：第一次加载第 1 页（默认 50 条/页）
        const result = await api.getFailures({ page: 1, limit: 50 });
        testSuiteData = result.data || [];
        renderFailSmartTable(result.total || testSuiteData.length);
    } catch (e) {
        console.error('加载数据失败:', e);
        container.innerHTML = '<div class="empty" style="text-align:center;padding:40px;color:var(--r)"><dfx-state data-kind="empty" data-label="加载失败"></dfx-state></div>';
    }
}


/**
 * 渲染失败用例 SmartTable
 */
function renderFailSmartTable(total) {
    const container = document.getElementById('test-suite-table-container');
    if (!container) return;

    const failFilterBarHtml = buildFailFilterBarHtml();
    const serverTotal = (typeof total === 'number') ? total : (failSmartTable?._serverTotal || testSuiteData.length);

    if (!failSmartTable) {
        failSmartTable = new SmartTable({
            containerId: 'test-suite-table-container',
            columns: FAIL_COLUMNS,
            data: testSuiteData,
            pageSize: 50,
            showIndex: false,
            showCheckboxColumn: true,
            serverSide: true,    // 服务端分页模式
            onPageChange: async (params) => {
                // 翻页/搜索/排序/筛选变化时调后端
                const apiParams = {
                    page: params.page,
                    limit: params.limit
                };
                // 搜索框文本：失败分析 tab 主要搜 failure_reason
                if (params.search) {
                    apiParams.failure_reason = params.search;
                }
                if (params.sortColumn) {
                    apiParams.sort = `${params.sortColumn}_${params.sortDirection || 'desc'}`;
                }
                Object.entries(params.filters || {}).forEach(([k, v]) => {
                    if (Array.isArray(v) && v.length > 0) apiParams[k] = v.join(',');
                    else if (typeof v === 'string' && v) apiParams[k] = v;
                });
                // 场景筛选：传入 scene_id 让后端按场景过滤
                if (failSceneFilterId) apiParams.scene_id = failSceneFilterId;
                // 相似原因分组开关
                apiParams.group_similar = failGroupSimilar ? '1' : '0';
                apiParams.date_range = failDateRange;
                try {
                    const result = await api.getFailures(apiParams);
                    testSuiteData = result.data || [];
                    return { data: result.data, total: result.total || 0 };
                } catch (e) {
                    console.error('[onPageChange] 加载失败:', e);
                    return { data: [], total: 0 };
                }
            },
            renderCheckboxCell: (row) => {
                if (!failBatchMode) return '<td class="st-checkbox-td" style="width:0;padding:0;border:none"></td>';
                const checked = failBatchSelectedRows.some(r => r.id === row.id) ? 'checked' : '';
                return `<td class="st-checkbox-td" style="width:28px;min-width:28px;padding:4px 0 4px 6px;border:1px solid var(--bd);border-right:none"><input type="checkbox" class="batch-checkbox fail-batch-cb" data-row-id="${row.id}" ${checked} onchange="onFailBatchRowCheck(this)" style="cursor:pointer;width:13px;height:13px;vertical-align:middle"></td>`;
            },
            onCheckboxHeaderClick: (checked) => {
                if (!failBatchMode) return;
                const cbs = document.querySelectorAll('.fail-batch-cb');
                const visibleRows = (failSmartTable._currentPageRows) || [];
                if (checked) {
                    // 全选当前页可见行（避免选中所有 10000 条）
                    visibleRows.forEach(row => {
                        if (!failBatchSelectedRows.some(r => r.id === row.id)) {
                            failBatchSelectedRows.push(row);
                        }
                    });
                } else {
                    // 取消全选当前页：从已选列表中移除当前页的行
                    const visibleIds = new Set(visibleRows.map(r => r.id));
                    failBatchSelectedRows = failBatchSelectedRows.filter(r => !visibleIds.has(r.id));
                }
                cbs.forEach(cb => { cb.checked = checked; });
                updateFailBatchSelectedCount();
            },
            defaultVisibleColumns: FAIL_COLUMNS_DEFAULT,
            storageKey: 'test-suite-fail-cols',
            filterBarHtml: failFilterBarHtml,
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
                // 失败分类和处理结果都是「自动化失败」专属字段：只有 test_result=auto_failed 才有分类值
                // 其他 test_result（未执行/执行中/阻塞/调试成功/自动化成功）都显示 -
                const isAutoFailed = row.test_result === 'auto_failed';
                if (key === 'failure_type') {
                    if (!isAutoFailed) return `<td style="color:var(--t2)">-</td>`;
                    return `<td>${getFailureTypeTag(row.failure_type)}</td>`;
                }
                if (key === 'test_result') {
                    const trMap = {
                        'auto_successed': { label: '自动化成功', cls: 'status-success' },
                        'auto_failed': { label: '自动化失败', cls: 'status-fail' },
                        'unexecuted': { label: '未执行', cls: 'status-pending' },
                        'running': { label: '执行中', cls: 'status-running' },
                        'block': { label: '阻塞', cls: 'status-warning' },
                        'debug_successed': { label: '调试成功', cls: 'status-success' }
                    };
                    const tr = trMap[row.test_result] || { label: row.test_result || '-', cls: 'status-pending' };
                    return `<td><span class="status-badge ${tr.cls}">${tr.label}</span></td>`;
                }
                if (key === 'handle_result') {
                    if (!isAutoFailed) return `<td style="color:var(--t2)">-</td>`;
                    return `<td>${getHandleResultTag(row.handle_result || row.process_status)}</td>`;
                }
                if (key === 'process_status') {
                    return `<td>${getProcessStatusTag(row.process_status)}</td>`;
                }
                if (key === 'result_desc') {
                    // 备注在「自动化失败/未执行」时可显示，其他状态显示 -
                    if (row.test_result !== 'auto_failed' && row.test_result !== 'unexecuted') return `<td style="color:var(--t2)">-</td>`;
                    return `<td style="font-size:12px;color:var(--t2);max-width:200px;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(row.result_desc || '')}">${escapeHtml(row.result_desc || '-')}</td>`;
                }
                if (key === 'actions') {
                    const caseName = escapeHtml(row.real_case_name || row.case_name);
                    const failureReason = escapeHtml(row.failure_reason || '').replace(/'/g, "\\'");
                    return `<td>
                        <button class="action-btn" onclick="showDetail(${row.id})">详情</button>
                        <button class="action-btn" onclick='openClassifyModal(${row.id}, "${row.failure_type || "待确认"}", "${row.process_status || "待确认"}", ${JSON.stringify(row).replace(/'/g,"&#39;")})'>分类</button>
                        <button class="action-btn danger" onclick="openIssueModal(${row.id}, '${caseName}', '${failureReason}')">Issue</button>
                    </td>`;
                }
                return `<td>${escapeHtml(row[key] ?? '-')}</td>`;
            },
            onFilterChange: (filtered) => {
                // 服务端分页模式下，filtered.length 是当前页数据数，应展示总数（_serverTotal）
                const total = failSmartTable?._serverTotal ?? filtered.length;
                const countEl = document.getElementById('test-suite-count');
                if (countEl) countEl.textContent = `共 ${total} 条`;
            }
        });
        // 设置默认排序：failure_count 降序
        failSmartTable.sortColumn = 'failure_count';
        failSmartTable.sortDirection = 'desc';
        failSmartTable.setDataServer(testSuiteData, serverTotal);
        // 若已有场景筛选，按场景过滤；否则展示全量
        onFailSceneFilterChange(failSceneFilterId);
    } else {
        failSmartTable.filterBarHtml = failFilterBarHtml;
        failSmartTable.setDataServer(testSuiteData, serverTotal);
        // 数据重新加载后按当前场景筛选回显
        onFailSceneFilterChange(failSceneFilterId);
    }
}

/**
 * 时间范围切换（all/today/yesterday/7d）
 */
function onFailDateRangeChange(value) {
    failDateRange = value || 'all';
    // 同步下拉框值（防止外部调用未设置）
    const sel = document.getElementById('fail-date-range');
    if (sel && sel.value !== failDateRange) sel.value = failDateRange;
    if (failViewMode === 'similar') {
        loadFailSimilarList();
    } else if (failSmartTable) {
        failSmartTable.currentPage = 1;
        if (typeof failSmartTable._triggerServerLoad === 'function') {
            failSmartTable._triggerServerLoad();
        } else {
            failSmartTable.render();
        }
    }
}

/**
 * 切换失败分析 tab 的视图（按用例列表 / 按相似原因）
 */
function switchFailView(mode) {
    failViewMode = mode;
    const listBtn = document.getElementById('fail-view-list-btn');
    const similarBtn = document.getElementById('fail-view-similar-btn');
    const listView = document.getElementById('fail-view-list');
    const similarView = document.getElementById('fail-view-similar');
    if (mode === 'similar') {
        if (listBtn) { listBtn.className = 'btn btn-secondary'; }
        if (similarBtn) { similarBtn.className = 'btn btn-secondary is-active'; }
        if (listView) listView.style.display = 'none';
        if (similarView) similarView.style.display = 'block';
        loadFailSimilarList();
    } else {
        if (listBtn) { listBtn.className = 'btn btn-secondary is-active'; }
        if (similarBtn) { similarBtn.className = 'btn btn-secondary'; }
        if (listView) listView.style.display = 'block';
        if (similarView) similarView.style.display = 'none';
    }
}

/**
 * 加载「按相似原因」左侧聚合列表
 */
async function loadFailSimilarList() {
    const listEl = document.getElementById('fail-similar-list');
    const countEl = document.getElementById('fail-similar-count');
    if (listEl) listEl.innerHTML = '<div style="padding:20px;text-align:center;color:var(--t2)">加载中...</div>';
    try {
        const params = new URLSearchParams({ group_similar: '1', min_count: '1', limit: '200', date_range: failDateRange });
        if (failSceneFilterId) params.set('pipeline_id', '');  // 不限单流水线，全局聚合
        const resp = await fetch(`/api/failures/grouped-by-reason?${params}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = await resp.json();
        failSimilarList = (json.data || []).filter(r => r.group_signature);  // 仅归并组
        if (countEl) countEl.textContent = `共 ${failSimilarList.length} 组相似原因`;
        renderFailSimilarList();
    } catch (e) {
        if (listEl) listEl.innerHTML = `<div style="padding:20px;color:#d44">加载失败: ${escapeHtml(e.message)}</div>`;
    }
}

/**
 * 渲染左侧聚合列表
 */
function renderFailSimilarList() {
    const listEl = document.getElementById('fail-similar-list');
    if (!listEl) return;
    const kw = failSimilarKeyword.trim().toLowerCase();
    const filtered = kw
        ? failSimilarList.filter(r => (r.failure_reason || '').toLowerCase().indexOf(kw) !== -1)
        : failSimilarList;
    if (filtered.length === 0) {
        listEl.innerHTML = '<div style="padding:20px;text-align:center;color:var(--t2)">无匹配数据</div>';
        return;
    }
    const html = filtered.map((r, i) => {
        const selected = i === failSimilarSelectedIdx;
        const reason = escapeHtml((r.failure_reason || '').slice(0, 200));
        const reasonFull = escapeHtml(r.failure_reason || '');
        const pipelines = (r.pipeline_names || []).slice(0, 3).map(escapeHtml).join('、');
        const morePipelines = (r.pipeline_names || []).length > 3 ? ` 等${r.pipeline_names.length}条` : '';
        return `<div onclick="selectFailSimilar(${i})" style="padding:8px 10px;cursor:pointer;border-bottom:1px solid var(--bd);background:${selected ? 'var(--active)' : 'transparent'};color:${selected ? 'var(--text)' : 'var(--t)'};box-shadow:${selected ? 'inset 2px 0 0 var(--accent)' : 'none'}" title="${reasonFull}">
            <div style="font-size:12px;line-height:1.4;margin-bottom:4px;max-height:42px;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${reason}</div>
            <div style="display:flex;gap:8px;font-size:11px;opacity:0.85">
                <span>失败 <b>${r.fail_count || 0}</b> 次</span>
                <span>${r.pipeline_count || 0} 条流水线</span>
                <span>未处理 ${r.unhandled_count || 0}</span>
            </div>
            <div style="font-size:11px;opacity:0.7;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${pipelines}${morePipelines}</div>
        </div>`;
    }).join('');
    listEl.innerHTML = html;
}

/**
 * 选中左侧某条原因，加载右侧详情（该原因下所有流水线的失败用例）
 */
async function selectFailSimilar(idx) {
    failSimilarSelectedIdx = idx;
    renderFailSimilarList();
    const r = failSimilarList[idx];
    const detailEl = document.getElementById('fail-similar-detail');
    if (!r || !detailEl) return;
    detailEl.innerHTML = '<div style="padding:20px;text-align:center;color:var(--t2)">加载中...</div>';
    try {
        const reasonsEncoded = encodeURIComponent((r.member_reasons || []).join('||'));
        const resp = await fetch(`/api/failures/by-reasons?reasons=${reasonsEncoded}&limit=500&date_range=${failDateRange}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = await resp.json();
        renderFailSimilarDetail(r, json.data || []);
    } catch (e) {
        detailEl.innerHTML = `<div style="padding:20px;color:#d44">加载失败: ${escapeHtml(e.message)}</div>`;
    }
}

/**
 * 渲染右侧详情（该原因下所有流水线的失败用例列表）
 */
function renderFailSimilarDetail(group, rows) {
    const detailEl = document.getElementById('fail-similar-detail');
    if (!detailEl) return;
    if (!rows || rows.length === 0) {
        detailEl.innerHTML = '<div style="padding:20px;text-align:center;color:var(--t2)">无失败用例</div>';
        return;
    }
    // 按流水线分组
    const byPipeline = {};
    for (const row of rows) {
        const k = row.pipeline_name || '(无流水线)';
        if (!byPipeline[k]) byPipeline[k] = [];
        byPipeline[k].push(row);
    }
    const pipelines = Object.keys(byPipeline).sort((a, b) => byPipeline[b].length - byPipeline[a].length);
    const headerHtml = `<div style="margin-bottom:8px;padding-bottom:8px;border-bottom:1px solid var(--bd)">
        <div style="font-size:13px;color:var(--t);font-weight:600;margin-bottom:4px">代表原因（${escapeHtml((group.group_signature || '').slice(0, 80))}...）</div>
        <div style="font-size:11px;color:var(--t2)">共 ${rows.length} 个失败用例，涉及 ${pipelines.length} 条流水线，组内 ${(group.member_reasons || []).length} 种原始原因变体</div>
    </div>`;
    const bodyHtml = pipelines.map(pName => {
        const items = byPipeline[pName];
        const itemHtml = items.slice(0, 50).map(it => {
            const caseName = escapeHtml((it.real_case_name || it.case_name || '').split(' (')[0]);
            const handleTag = it.handle_result && it.handle_result !== 'unhandle'
                ? `<span style="color:var(--c2)">已处理</span>`
                : `<span style="color:#d44">未处理</span>`;
            const time = it.last_occurrence ? new Date(it.last_occurrence).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
            return `<div style="padding:6px 0;border-bottom:1px dashed var(--bd);font-size:12px">
                <div style="display:flex;justify-content:space-between;gap:8px">
                    <span style="color:var(--t)">${caseName}</span>
                    <span style="white-space:nowrap">${handleTag} ${time}</span>
                </div>
                <div style="margin-top:3px;color:var(--t2);font-size:11px;max-height:40px;overflow:hidden;text-overflow:ellipsis">${escapeHtml((it.failure_reason || '').slice(0, 200))}</div>
            </div>`;
        }).join('');
        const moreCount = items.length > 50 ? `<div style="padding:4px 0;font-size:11px;color:var(--t2)">...还有 ${items.length - 50} 条</div>` : '';
        return `<div style="margin-bottom:10px">
            <div style="font-size:12px;color:var(--c);font-weight:600;padding:4px 0">📦 ${escapeHtml(pName)} <span style="font-weight:400;color:var(--t2)">(${items.length})</span></div>
            ${itemHtml}${moreCount}
        </div>`;
    }).join('');
    detailEl.innerHTML = headerHtml + bodyHtml;
}

/**
 * 左侧关键字过滤输入（debounce 300ms）
 */
function onFailSimilarKeywordInput(value) {
    failSimilarKeyword = value || '';
    clearTimeout(_failSimilarKeywordTimer);
    _failSimilarKeywordTimer = setTimeout(() => renderFailSimilarList(), 300);
}

/**
 * 获取失败分类标签
 */
function getFailureTypeTag(type) {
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

/**
 * 获取处理状态标签
 */
function getProcessStatusTag(status) {
    const statusMap = {
        '待确认': 'tag-pending',
        '处理中': 'tag-other',
        '等待bug解决': 'tag-bug',
        '等待资源': 'tag-env',
        '等待他人解决': 'tag-env',
        '本地重跑中': 'tag-auto',
        'CI重跑中': 'tag-auto',
        '未修改&本地重跑通过': 'tag-auto',
        '未修改&CI重跑通过': 'tag-auto',
        '修改&本地重跑通过': 'tag-auto',
        '修改&CI重跑通过': 'tag-auto',
        '人工执行通过': 'tag-auto',
        '删除用例': 'tag-other'
    };
    const cls = statusMap[status] || 'tag-pending';
    return `<span class="tag ${cls}">${status || '待确认'}</span>`;
}

/**
 * 获取处理结果标签（CRH handle_result 枚举值）
 */
function getHandleResultTag(handleResult) {
    // handle_result 可能是英文枚举值或中文（旧字段 process_status）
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
    // fallback: 可能是旧的中文 process_status 值，直接用 getProcessStatusTag
    return getProcessStatusTag(handleResult);
}

/**
 * 刷新数据
 */
function refreshTestSuite() {
    if (testSuiteCurrentTab === 'suite' && document.getElementById('pipeline-overview-details').open) {
        loadPipelineEnvironmentViews(true);
    }
    return loadPipelineView(testSuiteCurrentTab, true);
}

// ==================== 默认配置弹窗（流水线同步配置） ====================
// 配置存 config/pipeline.yaml 的 pipeline_sync 段，与「系统设置 → 定时任务」共用同一份。
// 弹窗只编辑当前工作区产品的规则；其它产品的规则原样带回，互不影响。

let pipelineSyncDraft = null;              // { enabled, cron, rules:[{product,version,paths}], versionsByProduct }
let pipelineSyncScope = 'HCI';             // 当前工作区产品名（CRH 口径）
let pipelineSyncProductVersions = {};      // { 产品名: [CRH 官方目录里的版本] }
let pipelineSyncProductVersionsError = ''; // CRH 产品目录读取失败时的原因
const pipelineSyncPathCache = {};          // `${产品}\0${版本}` -> { paths, tree_paths }
const pipelineSyncPathPending = new Set();
const pipelineSyncPathPickers = new Map(); // 版本 -> 路径多选实例
const pipelineSyncManualVersions = new Set(); // 手输新增的版本（CRH 目录里还没有的）
let pipelineSyncVersionPicker = null;

/** MultiSelectFilter 的按钮是 inline onclick window[uid]，实例必须自己挂上去，销毁时摘掉。 */
function pipelineSyncMountPicker(picker, slot) {
    picker.renderTo(slot);
    window[picker._uid] = picker;
    return picker;
}

function pipelineSyncDropPicker(picker) {
    if (picker && picker._uid) delete window[picker._uid];
}

function pipelineSyncPathKey(version) {
    return `${pipelineSyncScope}\u0000${version}`;
}

function pipelineSyncIsScope(product) {
    return String(product || '').toUpperCase() === String(pipelineSyncScope || '').toUpperCase();
}

function pipelineSyncRulesOf() {
    return (pipelineSyncDraft && pipelineSyncDraft.rules ? pipelineSyncDraft.rules : []).filter(rule => pipelineSyncIsScope(rule.product));
}

/** 当前产品名：优先沿用规则里的写法，其次 CRH 产品目录，最后按产品编码大写兜底。 */
function resolvePipelineSyncScope(code, rules) {
    const upper = String(code || '').toUpperCase();
    const fromRules = (rules || []).find(rule => String(rule.product || '').toUpperCase() === upper);
    if (fromRules) return String(fromRules.product).toUpperCase();
    const byName = Object.keys(pipelineSyncProductVersions).find(name => name.toUpperCase() === upper);
    if (byName) return byName;
    return upper || 'HCI';
}

/** 版本候选：CRH 官方目录优先，其次已同步过的版本、当前规则里的版本和手动新增的版本。 */
function pipelineSyncVersionOptions() {
    const synced = (pipelineSyncDraft?.versionsByProduct || {})[pipelineSyncScope] || [];
    const fromCrh = pipelineSyncProductVersions[pipelineSyncScope] || [];
    const current = pipelineSyncRulesOf().map(rule => rule.version);
    return [...new Set([...fromCrh, ...synced, ...current, ...pipelineSyncManualVersions])];
}

/** 路径候选：有流水线的路径 + 目录树路径 + 已保存但两处都没有的值（保证原值可见可改）。 */
function pipelineSyncPathCandidates(version, saved) {
    const cached = pipelineSyncPathCache[pipelineSyncPathKey(version)] || {};
    const live = cached.paths || [];
    const tree = cached.tree_paths || [];
    const extra = (saved || []).filter(value => !live.includes(value) && !tree.includes(value));
    return [...live, ...tree, ...extra];
}

async function pipelineSyncLoadPathOptions(version) {
    const key = pipelineSyncPathKey(version);
    if (!version || pipelineSyncPathCache[key] || pipelineSyncPathPending.has(key)) return;
    pipelineSyncPathPending.add(key);
    try {
        const url = `${API_BASE}/api/pipeline-sync/path-options?product=${encodeURIComponent(pipelineSyncScope)}&version=${encodeURIComponent(version)}`;
        const resp = await fetch(url, { credentials: 'include' });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || '读取失败');
        pipelineSyncPathCache[key] = { paths: data.paths || [], tree_paths: data.tree_paths || [] };
    } catch (e) {
        pipelineSyncPathCache[key] = { paths: [], tree_paths: [], error: e.message };
    } finally {
        pipelineSyncPathPending.delete(key);
    }
    const picker = pipelineSyncPathPickers.get(version);
    const rule = pipelineSyncRulesOf().find(item => item.version === version);
    if (picker && rule) {
        picker.updateOptions(pipelineSyncPathCandidates(version, rule.paths));
        // updateOptions 只换候选、不刷按钮文案，这里补一次，否则选中的路径数看不见
        if (typeof picker._refreshButton === 'function') picker._refreshButton();
    }
}

function renderPipelineSyncVersions() {
    const slot = document.getElementById('sync-version-slot');
    if (!slot) return;
    const selected = pipelineSyncRulesOf().map(rule => rule.version);
    pipelineSyncDropPicker(pipelineSyncVersionPicker);
    pipelineSyncVersionPicker = pipelineSyncMountPicker(new MultiSelectFilter({
        placeholder: '选择要拉取的版本',
        options: pipelineSyncVersionOptions(),
        selected,
        onChange: values => pipelineSyncSetVersions(values)
    }), slot);
    const count = document.getElementById('sync-version-count');
    if (count) count.textContent = `${selected.length} 个版本`;
}

function renderPipelineSyncRules() {
    const slot = document.getElementById('sync-rules-slot');
    if (!slot) return;
    pipelineSyncPathPickers.forEach(picker => pipelineSyncDropPicker(picker));
    pipelineSyncPathPickers.clear();
    const rules = pipelineSyncRulesOf();
    if (!rules.length) {
        slot.innerHTML = '<div style="color:var(--t3);font-size:12px">还没有选择版本。选好版本后，为每个版本配置路径前缀。</div>';
        return;
    }
    slot.innerHTML = rules.map((rule, index) => `
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <span style="min-width:88px;padding:4px 10px;background:var(--surface-3);border-radius:6px;color:var(--t);font-size:12px;text-align:center">${escHtml(rule.version)}</span>
            <div data-path-slot="${index}" style="flex:1;min-width:240px"></div>
        </div>
    `).join('');
    rules.forEach((rule, index) => {
        const pathSlot = slot.querySelector(`[data-path-slot="${index}"]`);
        if (!pathSlot) return;
        const picker = pipelineSyncMountPicker(new MultiSelectFilter({
            placeholder: '路径前缀（可多选）',
            options: pipelineSyncPathCandidates(rule.version, rule.paths),
            selected: rule.paths,
            onChange: values => { rule.paths = [...values]; }
        }), pathSlot);
        pipelineSyncPathPickers.set(rule.version, picker);
    });
}

/** 版本多选：新选的版本从空路径开始（不复制其它版本的路径），取消的版本连同路径一起移除。 */
function pipelineSyncSetVersions(values) {
    const draft = pipelineSyncDraft;
    if (!draft) return;
    const existing = pipelineSyncRulesOf();
    const next = values.map(version => existing.find(rule => rule.version === version)
        || { product: pipelineSyncScope, version, paths: [] });
    draft.rules = [...draft.rules.filter(rule => !pipelineSyncIsScope(rule.product)), ...next];
    renderPipelineSyncRules();
    const count = document.getElementById('sync-version-count');
    if (count) count.textContent = `${next.length} 个版本`;
    next.forEach(rule => pipelineSyncLoadPathOptions(rule.version));
}

/** 手输新增版本：CRH 目录里还没有的版本也能先配上，回车或点「添加版本」都行。 */
function pipelineSyncAddVersion() {
    const input = document.getElementById('sync-version-new');
    const version = (input?.value || '').trim();
    if (!version) {
        showToast('请输入版本号', 'error');
        return;
    }
    const current = pipelineSyncRulesOf().map(rule => rule.version);
    if (current.includes(version)) {
        showToast(`版本 ${version} 已在列表里`, 'error');
        return;
    }
    if (input) input.value = '';
    pipelineSyncManualVersions.add(version);
    // 先改草稿再重渲染版本多选：否则多选实例的 selected 还停在旧列表，
    // 用户接着在弹窗里点任何一项都会把刚加的版本丢掉。
    pipelineSyncSetVersions([...current, version]);
    renderPipelineSyncVersions();
}

function renderPipelineSyncConfig() {
    const body = document.getElementById('pipeline-sync-config-body');
    if (!body) return;
    const draft = pipelineSyncDraft;
    if (!draft) {
        body.innerHTML = '<p style="color:var(--r);font-size:13px">同步配置尚未加载完成，请关闭后重试。</p>';
        return;
    }
    body.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:12px">
            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
                <span style="min-width:96px;color:var(--t2);font-size:13px">定时同步</span>
                <label style="display:flex;align-items:center;gap:6px;font-size:13px;color:var(--t)">
                    <input type="checkbox" id="pipeline-sync-enabled" ${draft.enabled ? 'checked' : ''}> 启用
                </label>
                <span style="color:var(--t3);font-size:12px">关闭后定时任务不执行，仍可手动点「同步流水线」。</span>
            </div>
            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
                <span style="min-width:96px;color:var(--t2);font-size:13px">执行时间（cron）</span>
                <input type="text" id="pipeline-sync-cron" value="${escHtml(draft.cron)}" placeholder="0 4 * * *"
                    style="width:200px;padding:6px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px">
                <span style="color:var(--t3);font-size:12px">5 段式 cron，按服务器时区执行。</span>
            </div>
            <p style="color:var(--t2);font-size:12px;margin:0">
                按产品选择要拉取的版本（可多选），每个版本单独配置路径前缀；CRH 流水线 path 以任一前缀开头才会被拉取。
                套件类型按路径自动归类：含「稳定性」→ 稳定性，含「可靠性」→ 可靠性，其余 → 性能。
                路径候选里有流水线的排在前面，CRH 目录树里暂无流水线的排在后面（选这类路径本轮会拉到 0 条）。
            </p>
            ${pipelineSyncProductVersionsError
                ? `<p style="color:var(--y);font-size:12px;margin:0">版本候选读取 CRH 官方目录失败（${escHtml(pipelineSyncProductVersionsError)}），当前只显示已同步过的版本。</p>`
                : ''}
            <div style="padding:12px 14px;background:var(--surface-2);border-radius:10px">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                    <strong style="font-size:14px;color:var(--t)">${escHtml(pipelineSyncScope)}</strong>
                    <span style="color:var(--t3);font-size:12px" id="sync-version-count"></span>
                </div>
                <div style="color:var(--t2);font-size:12px;margin-bottom:6px">要拉取的版本</div>
                <div id="sync-version-slot"></div>
                <div style="display:flex;gap:8px;align-items:center;margin-top:8px">
                    <input type="text" id="sync-version-new" placeholder="输入新版本号（如 7.0.0）"
                        onkeydown="if (event.key === 'Enter') pipelineSyncAddVersion()"
                        style="width:220px;padding:5px 10px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px">
                    <button type="button" class="btn btn-secondary" onclick="pipelineSyncAddVersion()"
                        style="padding:5px 12px;font-size:12px">添加版本</button>
                </div>
                <div id="sync-rules-slot" style="display:flex;flex-direction:column;gap:8px;margin-top:12px"></div>
            </div>
            <p style="color:var(--t3);font-size:12px;margin:0">
                只展示当前工作区产品（${escHtml(pipelineSyncScope)}）的规则，其他产品的规则保持不变。
            </p>
        </div>
    `;
    renderPipelineSyncVersions();
    renderPipelineSyncRules();
}

async function openConfigModal() {
    const modal = document.getElementById('config-modal');
    if (!modal) return;
    modal.classList.add('show');
    pipelineSyncDraft = null;
    pipelineSyncProductVersions = {};
    pipelineSyncProductVersionsError = '';
    Object.keys(pipelineSyncPathCache).forEach(key => delete pipelineSyncPathCache[key]);
    pipelineSyncPathPending.clear();
    pipelineSyncPathPickers.clear();
    pipelineSyncManualVersions.clear();
    const body = document.getElementById('pipeline-sync-config-body');
    if (body) body.innerHTML = '<dfx-state data-kind="loading" data-label="正在加载同步配置…"></dfx-state>';
    const code = (window.PlatformProduct && PlatformProduct.current && PlatformProduct.current()) || 'hci';
    try {
        const [cfgResp, treeResp] = await Promise.all([
            fetch(`${API_BASE}/api/pipeline-sync/config`, { credentials: 'include' }),
            fetch(`${API_BASE}/api/crh/product-tree`, { credentials: 'include' }).catch(e => ({ ok: false, error: e })),
        ]);
        const cfg = await cfgResp.json();
        if (!cfgResp.ok || !cfg || cfg.error) throw new Error((cfg && cfg.error) || '读取失败');
        // 版本候选走 CRH 官方目录：失败不阻塞弹窗，回落到已同步过的版本
        if (treeResp && treeResp.ok) {
            const tree = await treeResp.json();
            if (Array.isArray(tree.data)) {
                tree.data.forEach(item => {
                    if (item && item.name) pipelineSyncProductVersions[item.name] = item.versions || [];
                });
            } else {
                pipelineSyncProductVersionsError = tree.error || '未知错误';
            }
        } else {
            pipelineSyncProductVersionsError = (treeResp && treeResp.error && treeResp.error.message) || '请求失败';
        }
        const rules = (Array.isArray(cfg.rules) ? cfg.rules : []).map(rule => ({
            product: rule.product,
            version: rule.version,
            paths: [...(rule.paths || [])]
        }));
        pipelineSyncScope = resolvePipelineSyncScope(code, rules);
        pipelineSyncDraft = {
            enabled: cfg.enabled !== false,
            cron: cfg.cron || '0 4 * * *',
            rules,
            versionsByProduct: cfg.versions_by_product || {}
        };
        renderPipelineSyncConfig();
        // 已配版本的路径候选也从 CRH 现拉，避免只看得到当初手填的值
        pipelineSyncRulesOf().forEach(rule => pipelineSyncLoadPathOptions(rule.version));
    } catch (e) {
        if (body) body.innerHTML = `<p style="color:var(--r);font-size:13px">读取同步配置失败：${escHtml(e.message)}</p>`;
    }
}

function closeConfigModal() {
    const modal = document.getElementById('config-modal');
    if (modal) modal.classList.remove('show');
    pipelineSyncDraft = null;
    pipelineSyncPathPickers.forEach(picker => pipelineSyncDropPicker(picker));
    pipelineSyncPathPickers.clear();
    pipelineSyncDropPicker(pipelineSyncVersionPicker);
    pipelineSyncVersionPicker = null;
}

async function saveConfig() {
    if (!pipelineSyncDraft) {
        showToast('同步配置尚未加载完成，请稍后再试', 'error');
        return;
    }
    const cron = (document.getElementById('pipeline-sync-cron')?.value || '').trim();
    if (!cron) {
        showToast('执行时间（cron）不能为空', 'error');
        return;
    }
    const enabled = !!document.getElementById('pipeline-sync-enabled')?.checked;
    const mine = pipelineSyncRulesOf().map(rule => ({
        product: pipelineSyncScope,
        version: String(rule.version || '').trim(),
        paths: (rule.paths || []).map(path => String(path).trim()).filter(path => path !== '')
    }));
    const empty = mine.find(rule => rule.paths.length === 0);
    if (empty) {
        showToast(`${empty.version} 至少要选一个路径前缀`, 'error');
        return;
    }
    const others = pipelineSyncDraft.rules.filter(rule => !pipelineSyncIsScope(rule.product));
    try {
        const resp = await fetch(`${API_BASE}/api/pipeline-sync/config`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ enabled, cron, rules: [...others, ...mine] })
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || '保存失败');
        showToast('同步配置已保存，下一次定时同步即按新规则执行', 'success');
        closeConfigModal();
    } catch (e) {
        showToast('保存失败：' + e.message, 'error');
    }
}

// ==================== 详情跳转 ====================

// 失败分析tab的「详情」按钮：跳转到流水线详情页，并按用例名 + 失败原因过滤（自动展开匹配的失败记录）
function showDetail(id) {
    const row = testSuiteData.find(d => d.id === id);
    if (!row) {
        showToast('未找到对应的失败记录', 'error');
        return;
    }
    const pipelineId = row.pipeline_id;
    if (!pipelineId) {
        showToast('该失败记录缺少流水线ID，无法跳转', 'error');
        return;
    }
    const caseName = row.real_case_name || row.case_name || '';
    // 优先用原始 failure_reason（详情页下拉的 value 是原始 reason）
    const reasonFilter = row.failure_reason || row.group_signature || '';
    // 把失败分析 tab 选的时间范围也带过去，详情页自动按时间过滤
    const dateRange = failDateRange && failDateRange !== 'all' ? failDateRange : '';
    switchPage('pipeline-detail', {
        pipeline_id: pipelineId,
        case_filter: caseName,
        reason_filter: reasonFilter,
        date_range: dateRange,
        from_failure: '1'
    });
}

function closeDetailModal() {
    document.getElementById('detail-modal').classList.remove('show');
}

/**
 * 打开通用 detail-modal，title + body 内容，body 可含自定义关闭按钮
 */
function openDetailModal(title, bodyHtml) {
    const el = document.getElementById('detail-modal');
    if (!el) return;
    document.getElementById('detail-modal-title').textContent = title;
    document.getElementById('detail-modal-body').innerHTML = bodyHtml;
    el.classList.add('show');
}

// ==================== 分类弹窗（CRH 对齐） ====================

// 缓存 CRH 枚举选项
let crhOptions = null;

async function loadCrhOptions() {
    if (crhOptions && crhOptions.test_result_options && crhOptions.test_result_options.length > 0) return crhOptions;
    try {
        const res = await fetch(`${API_BASE}/api/failures/crh-options`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        crhOptions = await res.json();
    } catch (e) {
        console.error('加载 CRH 选项失败:', e);
        // 不缓存失败结果，下次重试可重新加载
        return { test_result_options: [], handle_result_options: [], fail_reason_options: [], blocked_reason_options: [] };
    }
    return crhOptions;
}

// 当前表单状态
let classifyFormData = {
    id: '',
    test_result: 'auto_failed',
    failed_reason: '',
    failed_reason_detail: {},
    blocked_reason: '',
    blocked_reason_detail: '',
    handle_result: 'unhandle',
    result_desc: ''
};

async function openClassifyModal(id, failureType, processStatus, rowData) {
    await loadCrhOptions();
    classifyFormData.id = id;

    // 从 rowData 或旧字段推导初始值
    if (rowData) {
        classifyFormData.test_result = rowData.test_result || 'auto_failed';
        classifyFormData.handle_result = rowData.handle_result || 'unhandle';
        classifyFormData.result_desc = rowData.result_desc || '';
        if (rowData.test_result_detail) {
            const trd = typeof rowData.test_result_detail === 'string' ? JSON.parse(rowData.test_result_detail) : rowData.test_result_detail;
            classifyFormData.failed_reason = trd.failed_reason || '';
            classifyFormData.failed_reason_detail = trd.failed_reason_detail || {};
            classifyFormData.blocked_reason = trd.blocked_reason || '';
            classifyFormData.blocked_reason_detail = trd.blocked_reason_detail || '';
        } else {
            // 从旧字段映射
            const ftMap = { '产品bug': 'product_bug', '产品变更': 'product_changes', '缺少环境': 'lack_env', '基础设施': 'infrastructure', '测试设计': 'test_design', '环境故障': 'env_malfunction', '自动化问题': 'automation_issues' };
            classifyFormData.failed_reason = ftMap[failureType] || '';
            classifyFormData.failed_reason_detail = {};
            classifyFormData.blocked_reason = '';
            classifyFormData.blocked_reason_detail = '';
        }
    } else {
        classifyFormData.test_result = 'auto_failed';
        classifyFormData.handle_result = 'unhandle';
        classifyFormData.result_desc = '';
        classifyFormData.failed_reason = '';
        classifyFormData.failed_reason_detail = {};
        classifyFormData.blocked_reason = '';
        classifyFormData.blocked_reason_detail = '';
    }

    renderClassifyForm();
    document.getElementById('classify-modal').classList.add('on');
}

function renderClassifyForm() {
    const body = document.getElementById('classify-modal-body');
    if (!body) return;

    const opts = crhOptions || {};
    const trOpts = opts.test_result_options || [];
    const hrOpts = opts.handle_result_options || [];
    const frOpts = opts.fail_reason_options || [];
    const brOpts = opts.blocked_reason_options || [];

    const isAutoFailed = classifyFormData.test_result === 'auto_failed';
    const isBlock = classifyFormData.test_result === 'block';

    let html = `<input type="hidden" id="classify-id" value="${escapeHtml(classifyFormData.id)}">`;
    html += `<div style="display:flex;flex-direction:column;gap:16px">`;

    // 测试结果
    html += `<div class="filter-group"><span class="filter-label">测试结果</span>`;
    html += `<div style="display:flex;gap:12px;flex-wrap:wrap">`;
    trOpts.forEach(opt => {
        const checked = classifyFormData.test_result === opt.value ? 'checked' : '';
        html += `<label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:13px;color:var(--t)"><input type="radio" name="classify-test-result" value="${opt.value}" ${checked} onchange="onClassifyTestResultChange(this.value)"> ${escapeHtml(opt.label)}</label>`;
    });
    html += `</div></div>`;

    // 失败原因 + 子选项（test_result=auto_failed 时）
    if (isAutoFailed) {
        html += `<div class="filter-group"><span class="filter-label">失败原因</span>`;
        html += `<select class="filter-select" style="width:100%" onchange="onClassifyFailedReasonChange(this.value)">`;
        html += `<option value="">请选择失败原因</option>`;
        frOpts.forEach(opt => {
            const sel = classifyFormData.failed_reason === opt.value ? 'selected' : '';
            html += `<option value="${opt.value}" ${sel}>${escapeHtml(opt.label)}</option>`;
        });
        html += `</select></div>`;

        // 失败原因子选项
        html += `<div id="classify-failed-detail" style="margin-left:12px">${renderFailedReasonDetail()}</div>`;

        // 处理结果
        html += `<div class="filter-group"><span class="filter-label">处理结果</span>`;
        html += `<select class="filter-select" style="width:100%" onchange="onClassifyHandleResultChange(this.value)">`;
        html += `<option value="unhandle">未处理</option>`;
        hrOpts.forEach(opt => {
            const sel = classifyFormData.handle_result === opt.value ? 'selected' : '';
            html += `<option value="${opt.value}" ${sel}>${escapeHtml(opt.label)}</option>`;
        });
        html += `</select></div>`;
    }

    // 阻塞原因 + 子选项（test_result=block 时）
    if (isBlock) {
        html += `<div class="filter-group"><span class="filter-label">阻塞原因</span>`;
        html += `<select class="filter-select" style="width:100%" onchange="onClassifyBlockedReasonChange(this.value)">`;
        html += `<option value="">请选择阻塞原因</option>`;
        brOpts.forEach(opt => {
            const sel = classifyFormData.blocked_reason === opt.value ? 'selected' : '';
            html += `<option value="${opt.value}" ${sel}>${escapeHtml(opt.label)}</option>`;
        });
        html += `</select></div>`;

        html += `<div id="classify-blocked-detail" style="margin-left:12px">${renderBlockedReasonDetail()}</div>`;
    }

    // 备注
    html += `<div class="filter-group"><span class="filter-label">备注</span>`;
    html += `<textarea id="classify-result-desc" rows="2" style="width:100%;padding:8px 10px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;resize:vertical;box-sizing:border-box" placeholder="可选备注">${escapeHtml(classifyFormData.result_desc || '')}</textarea>`;
    html += `</div>`;

    html += `</div>`;
    body.innerHTML = html;
}

function renderFailedReasonDetail() {
    const frOpts = (crhOptions || {}).fail_reason_options || [];
    const fr = frOpts.find(o => o.value === classifyFormData.failed_reason);
    if (!fr) return '';

    let html = '';
    // product_bug → BugID 输入
    if (fr.subType === 'tagInput') {
        const existing = classifyFormData.failed_reason_detail[fr.subKey] || [];
        html += `<div style="margin-top:8px"><span style="font-size:12px;color:var(--t2)">BugID</span>`;
        html += `<div id="classify-bug-ids" style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">`;
        existing.forEach(bug => {
            html += `<span style="background:rgba(239,68,68,0.15);color:var(--r);padding:2px 8px;border-radius:4px;font-size:12px;display:flex;align-items:center;gap:4px">${escapeHtml(bug)} <span style="cursor:pointer" onclick="removeClassifyBugId('${escapeHtml(bug)}')">✕</span></span>`;
        });
        html += `</div>`;
        html += `<input type="text" id="classify-bug-input" style="margin-top:4px;width:200px;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px" placeholder="输入BugID回车添加" onkeydown="if(event.key==='Enter'){addClassifyBugId(this.value);this.value='';event.preventDefault()}">`;
        html += `</div>`;
    }
    // 缺少环境 — 分组 checkbox（subGroups 优先）
    else if (fr.subType === 'checkbox' && fr.subGroups) {
        html += renderGroupedCheckboxes(fr.subGroups, 'failed_reason_detail');
    }
    // checkbox 子选项
    else if (fr.subType === 'checkbox') {
        const subOpts = fr.subOptions || [];
        const selected = classifyFormData.failed_reason_detail[fr.subKey] || [];
        html += `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px">`;
        subOpts.forEach(opt => {
            const checked = selected.includes(opt.value) ? 'checked' : '';
            html += `<label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--t);cursor:pointer"><input type="checkbox" value="${opt.value}" ${checked} onchange="onClassifySubOptionChange('${fr.subKey}',this.value,this.checked)"> ${escapeHtml(opt.label)}</label>`;
        });
        html += `</div>`;
    }
    // 环境故障 — groupedCheckbox
    else if (fr.subType === 'groupedCheckbox') {
        html += renderGroupedCheckboxes(fr.subGroups, 'failed_reason_detail');
    }
    // textInput（如缺少工具）
    else if (fr.subType === 'textInput') {
        const val = classifyFormData.failed_reason_detail[fr.subKey] || '';
        html += `<input type="text" value="${escapeHtml(val)}" style="margin-top:8px;width:100%;padding:6px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px" onchange="onClassifyTextInputChange('${fr.subKey}',this.value)">`;
    }
    // none（如测试设计）— 无子选项
    return html;
}

function renderBlockedReasonDetail() {
    const brOpts = (crhOptions || {}).blocked_reason_options || [];
    const br = brOpts.find(o => o.value === classifyFormData.blocked_reason);
    if (!br) return '';

    let html = '';
    if (br.subType === 'tagInput') {
        const existing = classifyFormData.blocked_reason_detail?.[br.subKey] || [];
        html += `<div style="margin-top:8px"><span style="font-size:12px;color:var(--t2)">BugID</span>`;
        html += `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">`;
        existing.forEach(bug => {
            html += `<span style="background:rgba(239,68,68,0.15);color:var(--r);padding:2px 8px;border-radius:4px;font-size:12px">${escapeHtml(bug)}</span>`;
        });
        html += `</div>`;
        html += `<input type="text" style="margin-top:4px;width:200px;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px" placeholder="输入BugID回车添加" onkeydown="if(event.key==='Enter'){addClassifyBlockedBugId(this.value);this.value='';event.preventDefault()}">`;
        html += `</div>`;
    } else if (br.subType === 'checkbox' && br.subGroups) {
        html += renderGroupedCheckboxes(br.subGroups, 'blocked_reason_detail');
    } else if (br.subType === 'checkbox' && br.subOptions) {
        const selected = classifyFormData.blocked_reason_detail?.[br.subKey] || [];
        html += `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:8px">`;
        br.subOptions.forEach(opt => {
            const checked = selected.includes(opt.value) ? 'checked' : '';
            html += `<label style="display:flex;align-items:center;gap:4px;font-size:12px;color:var(--t);cursor:pointer"><input type="checkbox" value="${opt.value}" ${checked} onchange="onClassifyBlockedSubOptionChange('${br.subKey}',this.value,this.checked)"> ${escapeHtml(opt.label)}</label>`;
        });
        html += `</div>`;
    } else if (br.subType === 'textInput') {
        const val = classifyFormData.blocked_reason_detail?.[br.subKey] || '';
        html += `<input type="text" value="${escapeHtml(typeof val === 'string' ? val : '')}" style="margin-top:8px;width:100%;padding:6px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px" onchange="onClassifyBlockedTextInputChange('${br.subKey}',this.value)">`;
    }
    return html;
}

function renderGroupedCheckboxes(groups, detailField) {
    if (!groups) return '';
    let html = `<div style="margin-top:8px">`;
    groups.forEach(group => {
        html += `<div style="font-size:11px;color:var(--t3);margin:8px 0 4px;font-weight:500">${escapeHtml(group.label)}</div>`;
        html += `<div style="display:flex;flex-wrap:wrap;gap:6px 12px">`;
        const selected = (detailField === 'failed_reason_detail')
            ? (classifyFormData.failed_reason_detail?.[group.key || group.subKey] || [])
            : (classifyFormData.blocked_reason_detail?.[group.key || group.subKey] || []);
        group.options.forEach(opt => {
            const checked = selected.includes(opt.value) ? 'checked' : '';
            const handler = detailField === 'failed_reason_detail'
                ? `onClassifyGroupedSubOptionChange('${group.key || group.subKey}','${opt.value}',this.checked)`
                : `onClassifyBlockedGroupedSubOptionChange('${group.key || group.subKey}','${opt.value}',this.checked)`;
            html += `<label style="display:flex;align-items:center;gap:3px;font-size:12px;color:var(--t);cursor:pointer"><input type="checkbox" value="${opt.value}" ${checked} onchange="${handler}"> ${escapeHtml(opt.label)}</label>`;
        });
        html += `</div>`;
    });
    html += `</div>`;
    return html;
}

// ==================== 分类表单事件处理 ====================

function onClassifyTestResultChange(val) {
    classifyFormData.test_result = val;
    renderClassifyForm();
}

function onClassifyFailedReasonChange(val) {
    classifyFormData.failed_reason = val;
    // 重置 failed_reason_detail 为空模板
    const template = { product_bug: [], lack_env: [], infrastructure: [], product_changes: [], automation_issues: [], case_errors: [], hardware_errors: [], other: [] };
    classifyFormData.failed_reason_detail = template;
    renderClassifyForm();
}

function onClassifyBlockedReasonChange(val) {
    classifyFormData.blocked_reason = val;
    classifyFormData.blocked_reason_detail = {};
    renderClassifyForm();
}

function onClassifyHandleResultChange(val) {
    classifyFormData.handle_result = val;
}

function onClassifySubOptionChange(subKey, value, checked) {
    if (!classifyFormData.failed_reason_detail[subKey]) classifyFormData.failed_reason_detail[subKey] = [];
    if (checked) {
        if (!classifyFormData.failed_reason_detail[subKey].includes(value)) classifyFormData.failed_reason_detail[subKey].push(value);
    } else {
        classifyFormData.failed_reason_detail[subKey] = classifyFormData.failed_reason_detail[subKey].filter(v => v !== value);
    }
}

function onClassifyGroupedSubOptionChange(groupKey, value, checked) {
    if (!classifyFormData.failed_reason_detail[groupKey]) classifyFormData.failed_reason_detail[groupKey] = [];
    if (checked) {
        if (!classifyFormData.failed_reason_detail[groupKey].includes(value)) classifyFormData.failed_reason_detail[groupKey].push(value);
    } else {
        classifyFormData.failed_reason_detail[groupKey] = classifyFormData.failed_reason_detail[groupKey].filter(v => v !== value);
    }
}

function onClassifyBlockedSubOptionChange(subKey, value, checked) {
    if (!classifyFormData.blocked_reason_detail) classifyFormData.blocked_reason_detail = {};
    if (!classifyFormData.blocked_reason_detail[subKey]) classifyFormData.blocked_reason_detail[subKey] = [];
    if (checked) {
        if (!classifyFormData.blocked_reason_detail[subKey].includes(value)) classifyFormData.blocked_reason_detail[subKey].push(value);
    } else {
        classifyFormData.blocked_reason_detail[subKey] = classifyFormData.blocked_reason_detail[subKey].filter(v => v !== value);
    }
}

function onClassifyBlockedGroupedSubOptionChange(groupKey, value, checked) {
    if (!classifyFormData.blocked_reason_detail) classifyFormData.blocked_reason_detail = {};
    if (!classifyFormData.blocked_reason_detail[groupKey]) classifyFormData.blocked_reason_detail[groupKey] = [];
    if (checked) {
        if (!classifyFormData.blocked_reason_detail[groupKey].includes(value)) classifyFormData.blocked_reason_detail[groupKey].push(value);
    } else {
        classifyFormData.blocked_reason_detail[groupKey] = classifyFormData.blocked_reason_detail[groupKey].filter(v => v !== value);
    }
}

function onClassifyTextInputChange(subKey, value) {
    classifyFormData.failed_reason_detail[subKey] = value;
}

function onClassifyBlockedTextInputChange(subKey, value) {
    if (!classifyFormData.blocked_reason_detail) classifyFormData.blocked_reason_detail = {};
    classifyFormData.blocked_reason_detail[subKey] = value;
}

function addClassifyBugId(bugId) {
    if (!bugId.trim()) return;
    const key = 'product_bug';
    if (!classifyFormData.failed_reason_detail[key]) classifyFormData.failed_reason_detail[key] = [];
    if (!classifyFormData.failed_reason_detail[key].includes(bugId.trim())) {
        classifyFormData.failed_reason_detail[key].push(bugId.trim());
        renderClassifyForm();
    }
}

function removeClassifyBugId(bugId) {
    const key = 'product_bug';
    if (classifyFormData.failed_reason_detail[key]) {
        classifyFormData.failed_reason_detail[key] = classifyFormData.failed_reason_detail[key].filter(b => b !== bugId);
        renderClassifyForm();
    }
}

function addClassifyBlockedBugId(bugId) {
    if (!bugId.trim()) return;
    if (!classifyFormData.blocked_reason_detail) classifyFormData.blocked_reason_detail = {};
    if (!classifyFormData.blocked_reason_detail.product_bug) classifyFormData.blocked_reason_detail.product_bug = [];
    if (!classifyFormData.blocked_reason_detail.product_bug.includes(bugId.trim())) {
        classifyFormData.blocked_reason_detail.product_bug.push(bugId.trim());
        renderClassifyForm();
    }
}

// 注意：弹窗可能用 'show' 或 'on' 类打开，关闭时需同时移除两个类
function closeClassifyModal() {
    const modal = document.getElementById('classify-modal');
    if (modal) {
        modal.classList.remove('on');
        modal.classList.remove('show');
    }
}

async function saveClassify() {
    const id = classifyFormData.id;
    if (!id) { showToast('缺少记录ID', 'error'); return; }

    // 读取备注
    const descEl = document.getElementById('classify-result-desc');
    if (descEl) classifyFormData.result_desc = descEl.value;

    // 校验
    if (classifyFormData.test_result === 'auto_failed' && !classifyFormData.failed_reason) {
        showToast('请选择失败原因', 'error'); return;
    }
    if (classifyFormData.test_result === 'auto_failed' && (!classifyFormData.handle_result || classifyFormData.handle_result === 'unhandle')) {
        showToast('请选择处理结果', 'error'); return;
    }
    if (classifyFormData.test_result === 'block' && !classifyFormData.blocked_reason) {
        showToast('请选择阻塞原因', 'error'); return;
    }

    // 构建 test_result_detail
    const test_result_detail = {
        failed_reason: classifyFormData.failed_reason || '',
        failed_reason_detail: classifyFormData.failed_reason_detail || {},
        blocked_reason: classifyFormData.blocked_reason || '',
        blocked_reason_detail: classifyFormData.blocked_reason_detail || ''
    };

    // 旧字段映射（兼容）
    const ftMap = { product_bug: '产品bug', product_changes: '产品变更', lack_env: '缺少环境', infrastructure: '基础设施', test_design: '测试设计', env_malfunction: '环境故障', automation_issues: '自动化问题' };
    const hrMap = { handling: '处理中', waiting_bug_to_fixed: '等待bug解决', waiting_resource: '等待资源', waiting_others_to_fixed: '等待他人解决', rerun_for_local: '本地重跑中', rerun_for_ci: 'CI重跑中', unmodified_and_local_rerun_passed: '未修改&本地重跑通过', unmodified_and_ci_rerun_passed: '未修改&CI重跑通过', modified_and_local_rerun_passed: '修改&本地重跑通过', modified_and_ci_rerun_passed: '修改&CI重跑通过', manual_passed: '人工执行通过', delete_case: '删除用例', waiting_modify: '等待测试设计修改', unhandle: '待确认' };
    const failure_type = ftMap[classifyFormData.failed_reason] || '待确认';
    const process_status = hrMap[classifyFormData.handle_result] || '待确认';

    try {
        await api.updateFailure(id, {
            failure_type,
            process_status,
            test_result: classifyFormData.test_result,
            test_result_detail,
            handle_result: classifyFormData.handle_result,
            result_desc: classifyFormData.result_desc
        });
        showToast('分类已更新', 'success');
        closeClassifyModal();

        if (currentPage === 'pipeline-detail') {
            loadPipelineDetailAllCases();
        } else {
            loadTestSuiteData();
        }
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
    }
}

// ==================== 批量分类弹窗（按 failure_reason 批量标注） ====================

let batchClassifyFormData = {
    failure_reason: '',
    test_result: 'auto_failed',
    failed_reason: '',
    failed_reason_detail: {},
    blocked_reason: '',
    blocked_reason_detail: '',
    handle_result: 'unhandle',
    result_desc: ''
};

async function openBatchClassifyModal() {
    if (failBatchSelectedRows.length === 0) {
        showToast('请先勾选要批量分类的失败用例', 'error');
        return;
    }
    await loadCrhOptions();
    batchClassifyFormData = {
        test_result: 'auto_failed',
        failed_reason: '',
        failed_reason_detail: {},
        blocked_reason: '',
        blocked_reason_detail: '',
        handle_result: 'unhandle',
        result_desc: ''
    };
    renderBatchClassifyForm();
    document.getElementById('batch-classify-modal').classList.add('show');
}

function closeBatchClassifyModal() {
    const modal = document.getElementById('batch-classify-modal');
    if (modal) modal.classList.remove('show');
}

function onBatchClassifyTestResultChange(val) {
    batchClassifyFormData.test_result = val;
    renderBatchClassifyForm();
}

function onBatchClassifyFailedReasonChange(val) {
    batchClassifyFormData.failed_reason = val;
    batchClassifyFormData.failed_reason_detail = {};
    renderBatchClassifyForm();
}


function onBatchClassifyBlockedReasonChange(val) {
    batchClassifyFormData.blocked_reason = val;
    batchClassifyFormData.blocked_reason_detail = '';
    renderBatchClassifyForm();
}


function onBatchClassifyHandleResultChange(val) {
    batchClassifyFormData.handle_result = val;
}

function renderBatchClassifyForm() {
    const body = document.getElementById('batch-classify-modal-body');
    if (!body) return;

    const opts = crhOptions || {};
    const trOpts = opts.test_result_options || [];
    const hrOpts = opts.handle_result_options || [];
    const frOpts = opts.fail_reason_options || [];
    const brOpts = opts.blocked_reason_options || [];

    const isAutoFailed = batchClassifyFormData.test_result === 'auto_failed';
    const isBlock = batchClassifyFormData.test_result === 'block';

    let html = `<div style="display:flex;flex-direction:column;gap:16px">`;

    // 选中摘要（只读展示）
    const reasonCount = new Set(failBatchSelectedRows.map(r => r.failure_reason)).size;
    html += `<div class="filter-group"><span class="filter-label" style="color:var(--c);font-weight:600">选中摘要</span>`;
    html += `<div style="padding:10px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:8px;font-size:13px;color:var(--t)">已勾选 <b style="color:var(--c)">${failBatchSelectedRows.length}</b> 条失败用例，对应 <b style="color:var(--c)">${reasonCount}</b> 种不同 failure_reason。</div>`;
    html += `<div style="margin-top:4px;font-size:11.5px;color:var(--t2)">💡 提交后<strong>只更新勾选的 ${failBatchSelectedRows.length} 条记录</strong>，未勾选但 failure_reason 相同的记录不受影响。</div>`;
    html += `</div>`;

    // 测试结果
    html += `<div class="filter-group"><span class="filter-label">测试结果</span>`;
    html += `<div style="display:flex;gap:12px;flex-wrap:wrap">`;
    trOpts.forEach(opt => {
        const checked = batchClassifyFormData.test_result === opt.value ? 'checked' : '';
        html += `<label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:13px;color:var(--t)"><input type="radio" name="batch-classify-test-result" value="${opt.value}" ${checked} onchange="onBatchClassifyTestResultChange(this.value)"> ${escapeHtml(opt.label)}</label>`;
    });
    html += `</div></div>`;

    // 失败原因 + 子选项（test_result=auto_failed 时）
    if (isAutoFailed) {
        html += `<div class="filter-group"><span class="filter-label">失败分类</span>`;
        html += `<select class="filter-select" style="width:100%" onchange="onBatchClassifyFailedReasonChange(this.value)">`;
        html += `<option value="">请选择失败分类</option>`;
        frOpts.forEach(opt => {
            const sel = batchClassifyFormData.failed_reason === opt.value ? 'selected' : '';
            html += `<option value="${opt.value}" ${sel}>${escapeHtml(opt.label)}</option>`;
        });
        html += `</select></div>`;

        // 处理结果
        html += `<div class="filter-group"><span class="filter-label">处理结果</span>`;
        html += `<select class="filter-select" style="width:100%" onchange="onBatchClassifyHandleResultChange(this.value)">`;
        html += `<option value="unhandle">未处理</option>`;
        hrOpts.forEach(opt => {
            const sel = batchClassifyFormData.handle_result === opt.value ? 'selected' : '';
            html += `<option value="${opt.value}" ${sel}>${escapeHtml(opt.label)}</option>`;
        });
        html += `</select></div>`;
    }

    // 阻塞原因（test_result=block 时）
    if (isBlock) {
        html += `<div class="filter-group"><span class="filter-label">阻塞原因</span>`;
        html += `<select class="filter-select" style="width:100%" onchange="onBatchClassifyBlockedReasonChange(this.value)">`;
        html += `<option value="">请选择阻塞原因</option>`;
        brOpts.forEach(opt => {
            const sel = batchClassifyFormData.blocked_reason === opt.value ? 'selected' : '';
            html += `<option value="${opt.value}" ${sel}>${escapeHtml(opt.label)}</option>`;
        });
        html += `</select></div>`;
    }

    // 备注
    html += `<div class="filter-group"><span class="filter-label">备注</span>`;
    html += `<textarea id="batch-classify-result-desc" style="width:100%;min-height:80px;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);font-size:13px;box-sizing:border-box" oninput="batchClassifyFormData.result_desc=this.value">${escapeHtml(batchClassifyFormData.result_desc || '')}</textarea>`;
    html += `</div>`;

    html += `</div>`;
    body.innerHTML = html;
}

async function submitBatchClassify() {
    if (failBatchSelectedRows.length === 0) {
        showToast('请先勾选要批量分类的失败用例', 'error');
        return;
    }
    if (!batchClassifyFormData.test_result) {
        showToast('请选择测试结果', 'error');
        return;
    }
    if (batchClassifyFormData.test_result === 'auto_failed' && !batchClassifyFormData.failed_reason) {
        showToast('请选择失败分类', 'error');
        return;
    }
    if (batchClassifyFormData.test_result === 'auto_failed' && (!batchClassifyFormData.handle_result || batchClassifyFormData.handle_result === 'unhandle')) {
        showToast('请选择处理结果', 'error');
        return;
    }
    if (batchClassifyFormData.test_result === 'block' && !batchClassifyFormData.blocked_reason) {
        showToast('请选择阻塞原因', 'error');
        return;
    }

    // 读取备注
    const descEl = document.getElementById('batch-classify-result-desc');
    if (descEl) batchClassifyFormData.result_desc = descEl.value;

    // 提取选中行的 case id 列表（主键 id，精确匹配）
    const caseIds = failBatchSelectedRows.map(r => r.id).filter(Boolean);
    if (caseIds.length === 0) {
        showToast('选中行无有效 case id', 'error');
        return;
    }

    const test_result_detail = {
        failed_reason: batchClassifyFormData.failed_reason || '',
        failed_reason_detail: batchClassifyFormData.failed_reason_detail || {},
        blocked_reason: batchClassifyFormData.blocked_reason || '',
        blocked_reason_detail: batchClassifyFormData.blocked_reason_detail || ''
    };

    const btn = document.querySelector('#batch-classify-modal-footer .btn-primary');
    if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }

    try {
        const result = await api.post('/api/failures/batch-mark', {
            case_ids: caseIds,
            test_result: batchClassifyFormData.test_result,
            test_result_detail,
            handle_result: batchClassifyFormData.handle_result,
            result_desc: batchClassifyFormData.result_desc
        });
        const updated = result.updated || 0;
        showToast(`批量分类完成，更新 ${updated} 条（精确匹配勾选的 ${caseIds.length} 条）`, 'success');
        closeBatchClassifyModal();
        // 退出批量模式
        failBatchMode = false;
        failBatchSelectedRows = [];
        // 重新加载失败分析数据
        if (typeof loadTestSuiteData === 'function') loadTestSuiteData();
    } catch (e) {
        showToast('批量分类失败: ' + e.message, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '提交'; }
    }
}

// ==================== Issue弹窗 ====================

function openIssueModal(id, caseName, failureReason) {
    // #issue-source-type 是跨页共用的隐藏域（日志详情会把它写成 'log'）。
    // 不在这里显式定回 'failure' 的话，先点过日志详情的「创建问题」再回到本页，
    // 提交时会把 case_failure.id 当日志 id 走 UPDATE inspection_log，改错行且 issue_url 不落库。
    document.getElementById('issue-source-type').value = 'failure';
    document.getElementById('issue-failure-id').value = id;
    document.getElementById('issue-title').value = `失败：${caseName}`;
    document.getElementById('issue-description').value = `**失败原因：**\n${failureReason}\n\n**环境：**\n待补充\n\n**复现步骤：**\n1. \n\n**期望结果：**\n\n**实际结果：**`;

    // 加载GitLab配置
    loadGitLabConfig();

    document.getElementById('issue-modal').classList.add('on');
}

// 注意：弹窗可能用 'show' 或 'on' 类打开，关闭时需同时移除两个类
// 参见 CSS: .modal.show,.modal.on{display:flex}
function closeIssueModal() {
    const modal = document.getElementById('issue-modal');
    if (modal) {
        modal.classList.remove('on');
        modal.classList.remove('show');
    }
}

async function loadGitLabConfig() {
    try {
        const result = await api.get('/api/gitlab/config');
        if (result) {
            document.getElementById('issue-base-url').value = result.base_url || 'http://code.sangfor.org';
            document.getElementById('issue-project').value = result.project || '';
            document.getElementById('issue-assignee').value = result.assignee || '';
            document.getElementById('issue-labels').value = (result.labels || []).join(',');
        }
    } catch (e) {
        document.getElementById('issue-base-url').value = 'http://code.sangfor.org';
    }
}

async function submitIssue() {
    console.log('[Issue] 开始提交Issue');
    const recordId = document.getElementById('issue-failure-id').value;
    const sourceType = document.getElementById('issue-source-type').value || 'failure';
    const baseUrl = document.getElementById('issue-base-url').value;
    let project = document.getElementById('issue-project').value;

    // project 可能是完整 URL（如 http://mq.code.sangfor.org/00000/dfx-issues），提取路径部分
    if (project.startsWith('http://') || project.startsWith('https://')) {
        try {
            const urlObj = new URL(project);
            project = urlObj.pathname.replace(/^\//, '');  // 去掉开头的 /
        } catch (_) {}
    }
    const title = document.getElementById('issue-title').value;
    const assignee = document.getElementById('issue-assignee').value;
    const labels = document.getElementById('issue-labels').value;
    const description = document.getElementById('issue-description').value;
    const notifyAssignee = document.getElementById('issue-notify-assignee').checked;

    console.log('[Issue] 字段值:', { recordId, sourceType, baseUrl, project, title, assignee, notifyAssignee });

    if (!title || !project) {
        showToast('请填写标题和项目', 'error');
        return;
    }

    const btn = document.getElementById('issue-submit-btn');
    btn.disabled = true;
    btn.textContent = '创建中...';

    try {
        // 检查Token（服务端凭据表，按当前登录人取）
        const token = await resolveCredentialFromServer(baseUrl);
        if (!token) {
            showTokenModal(baseUrl);
            btn.disabled = false;
            btn.textContent = '创建';
            return;
        }

        // 构建Issue请求体
        const issueBody = {
            title,
            description,
            labels: labels || undefined
        };

        // 只有勾选"通知处理人"时才设置指派人
        if (notifyAssignee && assignee) {
            issueBody.assignee_username = assignee;
        }

        console.log('[Issue] 发送请求到:', `${baseUrl}/api/v4/projects/${encodeURIComponent(project)}/issues`);

        // 创建GitLab Issue
        const scoped = Boolean(window.PlatformProduct?.current());
        const gitlabResult = scoped ? await fetch(`${API_BASE}/api/issues/create`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, description, baseUrl, project, token, labels, assignee: notifyAssignee ? assignee : undefined })
        }) : await fetch(`${baseUrl}/api/v4/projects/${encodeURIComponent(project)}/issues`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'PRIVATE-TOKEN': token
            },
            body: JSON.stringify(issueBody)
        });

        console.log('[Issue] 响应状态:', gitlabResult.status);

        // 区分不同错误类型
        if (!gitlabResult.ok) {
            const contentType = gitlabResult.headers.get('content-type') || '';
            let errorDetail = '';
            try {
                // 优先从 JSON 响应中提取错误信息
                if (contentType.includes('application/json')) {
                    const errData = await gitlabResult.json();
                    errorDetail = errData.message || errData.error || JSON.stringify(errData);
                } else {
                    errorDetail = `HTTP ${gitlabResult.status}`;
                }
            } catch (_) {
                errorDetail = `HTTP ${gitlabResult.status}`;
            }

            if (gitlabResult.status === 401 || gitlabResult.status === 403) {
                // Token 无效或权限不足
                console.error('[Issue] Token无效或权限不足:', errorDetail);
                showToast('Token 已过期或无权限，请重新配置', 'error');
                showTokenModal(baseUrl);
            } else {
                // 其他错误（404 项目不存在、400 参数错误等）
                console.error('[Issue] 创建失败:', errorDetail);
                showToast(`创建Issue失败: ${errorDetail}`, 'error');
            }
            btn.disabled = false;
            btn.textContent = '创建';
            return;
        }

        const payload = await gitlabResult.json();
        const data = scoped ? payload.issue : payload;
        console.log('[Issue] 响应数据:', data);

        if (data.web_url) {
            console.log('[Issue] Issue创建成功:', data.web_url);
            // 根据来源类型更新不同的记录
            if (sourceType === 'log' && recordId) {
                // 更新日志记录的issue_url
                await fetch(`${API_BASE}/api/ops/logs/${recordId}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ issue_url: data.web_url })
                });
            } else if (sourceType === 'failure' && recordId) {
                // 更新失败记录的issue_url
                await api.updateFailure(recordId, { issue_url: data.web_url });
            }
            // sourceType 为 'banner_alert'、'core_file' 等类型时不更新本地记录

            showToast('Issue创建成功', 'success');
            closeIssueModal();

            // 根据来源类型刷新不同页面
            if (sourceType === 'log') {
                if (typeof filterLogDetailLogs === 'function') filterLogDetailLogs();
            } else if (sourceType === 'failure') {
                loadTestSuiteData();
            }
            // sourceType 为 'banner_alert'、'core_file' 等类型时不刷新页面

            // 打开Issue页面
            window.open(data.web_url, '_blank');
        } else {
            console.log('[Issue] 创建失败:', data.message);
            showToast('创建失败: ' + (data.message || '未知错误'), 'error');
        }
    } catch (e) {
        console.error('[Issue] 异常:', e);
        showToast('创建失败: ' + e.message, 'error');
    }

    btn.disabled = false;
    btn.textContent = '创建';
}

// ==================== Token弹窗 ====================

function showTokenModal(baseUrl) {
    const domain = new URL(baseUrl).hostname;
    document.getElementById('token-domain').textContent = domain;
    document.getElementById('token-url').value = baseUrl;
    document.getElementById('token-input').value = '';
    document.getElementById('token-modal').classList.add('show');
}

function closeTokenModal() {
    document.getElementById('token-modal').classList.remove('show');
}

async function saveToken() {
    const baseUrl = document.getElementById('token-url').value;
    const token = document.getElementById('token-input').value;

    if (!token) {
        showToast('请输入令牌', 'error');
        return;
    }

    try {
        await saveCredentialToServer(baseUrl, token);
        showToast('令牌已保存到服务端', 'success');
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
        return;
    }
    closeTokenModal();
}

// ==================== 用例环境Tab ====================

/**
 * 加载用例环境全部数据（客户端过滤/排序/分页）
 */
async function loadTestSuiteEnvData() {
    const container = document.getElementById('env-fail-table-container');
    if (!container) return;

    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        // 加载全部数据，用大limit替代服务端分页
        const response = await fetch(`${API_BASE}/api/cases/environments?limit=10000`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const result = await response.json();

        testSuiteEnvData = result.data || [];

        renderEnvFailSmartTable();
    } catch (e) {
        console.error('加载用例环境数据失败:', e);
        container.innerHTML = '<div class="empty" style="text-align:center;padding:40px;color:var(--r)"><dfx-state data-kind="empty" data-label="加载失败"></dfx-state></div>';
    }
}

/**
 * 渲染用例环境 SmartTable
 */
function renderEnvFailSmartTable() {
    const container = document.getElementById('env-fail-table-container');
    if (!container) return;

    if (!envFailSmartTable) {
        envFailSmartTable = new SmartTable({
            containerId: 'env-fail-table-container',
            columns: ENV_FAIL_COLUMNS,
            data: testSuiteEnvData,
            pageSize: 50,
            showIndex: false,
            defaultVisibleColumns: ENV_FAIL_COLUMNS_DEFAULT,
            storageKey: 'test-suite-env-fail-cols',
            renderCell: (row, col, idx) => {
                const key = col.key;

                if (key === 'case_name') {
                    return `<td style="max-width:250px;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(row.case_name)}">${escapeHtml(row.case_name)}</td>`;
                }
                if (key === 'pipeline_name') {
                    return `<td style="max-width:200px;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(row.pipeline_name)}">${escapeHtml(row.pipeline_name)}</td>`;
                }
                if (key === 'env_list') {
                    return `<td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;font-size:12px;color:var(--t2)" title="${escapeHtml(row.env_list)}">${escapeHtml(row.env_list || '-')}</td>`;
                }
                if (key === 'has_success') {
                    const hasSuccess = row.has_success === 1;
                    const successTag = hasSuccess
                        ? '<span style="color:var(--g);font-weight:600">✓ 有成功</span>'
                        : '<span style="color:var(--r);font-weight:600">✗ 无成功</span>';
                    return `<td style="text-align:center">${successTag}</td>`;
                }
                if (key === 'total_runs') {
                    return `<td style="text-align:center">${row.total_runs || 0}</td>`;
                }
                if (key === 'pass_count') {
                    return `<td style="text-align:center;color:var(--g)">${row.pass_count || 0}</td>`;
                }
                return `<td>${escapeHtml(row[key] ?? '-')}</td>`;
            },
            onFilterChange: (filtered) => {
                const countEl = document.getElementById('test-suite-env-count');
                if (countEl) countEl.textContent = `共 ${filtered.length} 条`;
            }
        });
        envFailSmartTable.render();
    } else {
        envFailSmartTable.setData(testSuiteEnvData);
    }
}

// ==================== 测试套Tab ====================

/**
 * 渲染测试套表格单元格（SmartTable renderCell 回调）
 */
function renderSuiteCell(suite, col) {
    const key = col.key;

    if (key === 'name') {
        return `<td style="max-width:500px">
            <div class="expandable" onclick="toggleTsSuiteExpand(this, 'ts-suite-${suite.id}')">
                <span class="arrow">▶</span>
                <span title="${escapeHtml(suite.name || '')}">${escapeHtml(suite.name || '-')}</span>
            </div>
            <div class="expand-content" id="ts-suite-${suite.id}">
                <div style="margin-bottom:8px"><strong>流水线ID:</strong> ${suite.pipeline_id || '-'}</div>
                <div style="margin-bottom:8px"><strong>流水线编号:</strong> ${suite.pipeline_num || '-'}</div>
                <div style="margin-bottom:8px"><strong>路径:</strong> ${suite.path || '-'}</div>
                <div style="margin-bottom:8px"><strong>特性:</strong> ${suite.feature || '-'}</div>
                <div style="margin-bottom:8px"><strong>流水線类型:</strong> ${suite.config_type || '-'}</div>
                <div style="margin-bottom:8px"><strong>ecloud分支:</strong> ${suite.ecloud_branch || '-'}</div>
                <div style="margin-bottom:8px"><strong>testclaw分支:</strong> ${suite.testclaw_branch || '-'}</div>
                <div style="margin-bottom:8px"><strong>产品仓库分支:</strong> ${suite.testclaw_product_branch || suite.build_info?.testclaw_product_branch || '-'}</div>
                <div style="margin-bottom:8px"><strong>产品仓库地址:</strong> ${suite.testclaw_product_url || suite.build_info?.testclaw_product_url || '-'}</div>
                <div style="margin-bottom:8px"><strong>测试框架:</strong> ${suite.git_repo || suite.build_info?.git_repo || '-'}</div>
                <div style="margin-bottom:8px"><strong>epoch分支:</strong> ${suite.epoch_branch || '-'}</div>
                <div style="margin-bottom:8px"><strong>并发数:</strong> ${suite.concurrency || '-'}</div>
                <div style="margin-bottom:8px"><strong>xdist:</strong> ${suite.xdist || '-'}</div>
                <div style="margin-bottom:8px"><strong>运行集合:</strong> ${suite.run_set || '-'}</div>
                <div style="margin-bottom:8px"><strong>用例目录:</strong> ${suite.config_catalog || '-'}</div>
                <div style="margin-bottom:8px"><strong>CPU类型:</strong> ${suite.config_cpu_type || suite.cpu_type || '-'}</div>
                <div style="margin-bottom:8px"><strong>TL级别:</strong> ${suite.config_tlx_tag || suite.tlx_tag || '-'}</div>
                <div style="margin-bottom:8px"><strong>环境:</strong> ${suite.env_version ? suite.env_version.split(/[,\s]+/).filter(p => /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p)).map(ip => `<span class="env-tag">${ip}</span>`).join('') : '-'}</div>
                <div style="margin-bottom:8px"><strong>责任人:</strong> ${suite.tester || '-'}</div>
                <div style="margin-bottom:8px"><strong>状态:</strong> ${suite.status || '-'}</div>
                <div style="margin-bottom:8px"><strong>进度:</strong> ${suite.progress || 0}%</div>
                <div style="margin-bottom:8px"><strong>描述:</strong> ${suite.desc || '-'}</div>
            </div>
        </td>`;
    }

    if (key === 'suite_type') {
        const typeName = getTypeName(suite.suite_type);
        const typeClass = `type-${suite.suite_type}`;
        return `<td><span class="${typeClass}">${typeName}</span></td>`;
    }

    if (key === 'status') {
        const statusClass = getStatusClass(suite.status);
        return `<td><span class="st ${statusClass}">${suite.status || '-'}</span></td>`;
    }

    if (key === 'is_active') {
        return `<td>${suite.is_active ? '启用' : '禁用'}</td>`;
    }

    if (key === 'env_version') {
        return `<td style="max-width:180px;font-size:12px;color:var(--t2)">
            ${suite.env_version ? suite.env_version.split(/[,\s]+/).filter(p => /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p)).map(ip => `<span class="env-tag">${ip}</span>`).join('') : '-'}
        </td>`;
    }

    if (key === 'progress') {
        return `<td>${suite.progress || 0}%</td>`;
    }

    if (key === 'last_execution_time') {
        return `<td>${suite.last_execution_time ? formatDate(suite.last_execution_time) : '-'}</td>`;
    }

    if (key === 'issue_count') {
        const issueCount = suite.issue_count || 0;
        return `<td style="color:${issueCount > 0 ? 'var(--r)' : 'var(--g)'};cursor:pointer" onclick="viewPipelineFailures('${suite.pipeline_id}')">${issueCount}</td>`;
    }

    if (key === 'timed_tasks') {
        const tasks = suite.timed_tasks || [];
        if (tasks.length === 0) return '<td style="color:var(--t2)">-</td>';

        const merged = mergeTimedTasksForDisplay(tasks);
        const cards = merged.map(item => renderTimedTaskBadge(item)).join('');
        return `<td style="font-size:12px;padding:6px 8px"><div style="display:flex;flex-direction:column;gap:4px;max-width:340px">${cards}</div></td>`;
    }

    if (key === 'actions') {
        const crhBaseUrl = 'https://crh.sangfor.com/#/ares/test-manage/assembly-line-manage/components/standardlinetab/detail';
        const crhUrl = suite.pipeline_id ? `${crhBaseUrl}?id=${encodeURIComponent(suite.pipeline_id)}&name=${encodeURIComponent(suite.name || '')}&tab=LineTable${suite.feature ? '&feature=' + encodeURIComponent(suite.feature) : ''}&pageTab=buildProcess` : '';
        return `<td>
            <button class="action-btn" onclick="showTsSuiteDetail(${suite.id})">详情</button>
            <button class="action-btn" onclick="viewPipelineFailures('${suite.pipeline_id}')" style="background:rgba(239,68,68,0.2);color:var(--r)">失败分析</button>
            ${crhUrl ? `<button class="action-btn secondary" onclick="window.open('${crhUrl}', '_blank')">查看</button>` : ''}
        </td>`;
    }

    // 从 build_info JSON 中读取
    if (key === 'testclaw_product_branch') {
        return `<td>${suite.testclaw_product_branch || suite.build_info?.testclaw_product_branch || '-'}</td>`;
    }
    if (key === 'testclaw_product_url') {
        return `<td style="max-width:250px;overflow:hidden;text-overflow:ellipsis">${suite.testclaw_product_url || suite.build_info?.testclaw_product_url || '-'}</td>`;
    }
    if (key === 'git_repo') {
        return `<td style="max-width:250px;overflow:hidden;text-overflow:ellipsis">${suite.git_repo || suite.build_info?.git_repo || '-'}</td>`;
    }

    // 默认渲染
    const val = suite[key] ?? '-';
    const maxW = (key === 'tester' || key === 'ecloud_branch' || key === 'config_catalog') ? 'max-width:120px;overflow:hidden;text-overflow:ellipsis;' : '';
    return `<td style="${maxW}" title="${key === 'tester' || key === 'ecloud_branch' || key === 'config_catalog' ? escapeHtml(String(val)) : ''}">${escapeHtml(String(val))}</td>`;
}

/**
 * 加载测试套数据
 */
/**
 * 从总览打开对应环境的流水线。
 */
function jumpToSuiteListByEnv(envIp) {
    if (!envIp) return;
    document.getElementById('pipeline-overview-details').open = false;
    testSuiteSwitchTab('suite');
    filterSuiteByEnv(envIp);
}

/**
 * 按环境 IP 过滤流水线列表：直接用表格「环境」列的文本筛选，
 * 不再单独维护一个下拉（两者是同一件事，重复一套状态会互相覆盖）。
 */
function filterSuiteByEnv(envIp) {
    if (!envIp) return;
    const apply = () => {
        if (!suiteSmartTable) return false;
        suiteSmartTable.applyTextFilter('env_version', envIp);
        return true;
    };
    // 表格可能还没建好（页面首次进入的时序），等一下再试一次
    if (!apply()) setTimeout(apply, 800);
}

async function fetchTestSuitePipelines() {
    const rows = [];
    const limit = 200;
    for (let page = 1; ; page++) {
        const result = await api.getPipelines({ page, limit });
        const batch = Array.isArray(result.data) ? result.data : [];
        rows.push(...batch);
        if (batch.length < limit) return rows;
    }
}

async function loadTestSuiteSuiteData(page = 1, forceRefresh = false) {
    testSuiteSuitePage = page;

    if (forceRefresh || testSuiteSuiteAllData.length === 0) {
        if (!testSuitePipelineRequest) {
            testSuitePipelineRequest = fetchTestSuitePipelines()
                .then(rows => { testSuiteSuiteAllData = rows; })
                .catch(error => { console.error('加载流水线失败:', error); })
                .finally(() => { testSuitePipelineRequest = null; });
        }
        await testSuitePipelineRequest;
    }

    testSuiteSuiteData = testSuiteSuiteAllData;
    testSuiteSuiteTotal = testSuiteSuiteData.length;

    // 创建或更新 SmartTable
    const container = document.getElementById('ts-suite-table-container');
    if (!container) return;

    // 批量操作的筛选栏（场景下拉 + 批量按钮）
    const filterBarExtra = buildSuiteFilterBarHtml();

    if (!suiteSmartTable) {
        suiteSmartTable = new SmartTable({
            containerId: 'ts-suite-table-container',
            columns: SUITE_SMART_TABLE_COLUMNS,
            data: testSuiteSuiteData,
            sourceData: testSuiteSuiteAllData,  // 全量数据用于列筛选选项计算
            pageSize: testSuitePageSize,
            showIndex: false,
            showCheckboxColumn: true,
            renderCheckboxCell: (suite) => {
                if (!batchMode) return '<td class="st-checkbox-td" style="width:0;padding:0;border:none"></td>';
                return '<td class="st-checkbox-td" style="width:28px;min-width:28px;padding:4px 0 4px 6px;border:1px solid var(--bd);border-right:none"><input type="checkbox" class="batch-checkbox batch-row-cb" value="' + suite.id + '" onchange="updateBatchSelectedCount()" style="cursor:pointer;width:13px;height:13px;vertical-align:middle"></td>';
            },
            onCheckboxHeaderClick: (checked) => {
                const checkboxes = document.querySelectorAll('.batch-row-cb');
                checkboxes.forEach(cb => { cb.checked = checked; });
                updateBatchSelectedCount();
            },
            defaultVisibleColumns: ['name', 'version', 'timed_tasks', 'env_version', 'actions'],
            pinnedLeftColumns: ['name'],
            pinnedRightColumns: ['actions'],
            renderCell: renderSuiteCell,
            filterBarHtml: filterBarExtra,
            onFilterChange: (filtered) => {
                testSuiteSuiteData = filtered;
                testSuiteSuiteTotal = filtered.length;
            }
        });
    }
    onSuiteSceneFilterChange(sceneFilterId);
}

/**
 * 展开/收起测试套详情
 */
function toggleTsSuiteExpand(el, id) {
    el.classList.toggle('expanded');
    document.getElementById(id).classList.toggle('show');
}

/**
 * 查看流水线失败分析
 */
function viewPipelineFailures(pipelineId) {
    if (!pipelineId) {
        showToast('缺少流水线ID', 'error');
        return;
    }
    switchPage('pipeline-detail', { pipeline_id: pipelineId });
}


/**
 * 获取类型名称
 */
function getTypeName(type) {
    const map = {
        'stability': '稳定性',
        'performance': '性能',
        'reliability': '可靠性'
    };
    return map[type] || type || '-';
}

/**
 * 获取状态样式类
 */
function getStatusClass(status) {
    const map = {
        '执行中': 'running',
        '已完成': 'success',
        '待执行': 'pending',
        '失败': 'failed',
        '中断': 'interrupted',
        '使用中': 'running',
        '空闲': 'idle',
        '异常': 'error',
        '离线': 'maintenance'
    };
    return map[status] || '';
}

/**
 * 格式化定时任务用于详情弹窗展示
 */
function formatTimedTasksForDetail(tasks) {
    if (!tasks || tasks.length === 0) return '<span style="color:var(--t2)">-</span>';

    const merged = mergeTimedTasksForDisplay(tasks);
    return merged.map(item => {
        const display = item.envIp ? `${item.text}(<span style="color:#f59e0b">${escapeHtml(item.envIp)}</span>)` : escapeHtml(item.text);
        return `<span style="display:inline-block;background:rgba(59,130,246,0.15);color:#3b82f6;padding:2px 8px;border-radius:12px;font-size:12px;margin:2px;white-space:nowrap">${display}</span>`;
    }).join(' ');
}

/**
 * 显示测试套详情弹窗
 */
async function showTsSuiteDetail(id) {
    let suite;
    const cached = testSuiteSuiteAllData.find(s => s.id === id);
    if (cached) {
        suite = { ...cached };
    }

    try {
        const result = await api.getPipeline(id);
        if (result?.data) {
            // 只合并非空字段，保留缓存中的 env_version
            const apiData = result.data;
            for (const key of Object.keys(apiData)) {
                if (apiData[key] !== null && apiData[key] !== undefined && apiData[key] !== '') {
                    suite[key] = apiData[key];
                }
            }
        }
    } catch (e) {
        console.error('获取测试套详情失败:', e);
    }

    if (!suite) return;

    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    title.textContent = suite.name || '测试套详情';

    body.innerHTML = `
        <div class="detail-grid">
            <div class="detail-item"><label>流水线ID</label><span>${suite.pipeline_id || '-'}</span></div>
            <div class="detail-item"><label>流水线编号</label><span>${suite.pipeline_num || '-'}</span></div>
            <div class="detail-item"><label>版本</label><span>${suite.version || '-'}</span></div>
            <div class="detail-item"><label>类型</label><span>${getTypeName(suite.suite_type) || '-'}</span></div>
            <div class="detail-item"><label>流水線类型</label><span>${suite.config_type || '-'}</span></div>
            <div class="detail-item"><label>启用</label><span>${suite.is_active ? '启用' : '禁用'}</span></div>
            <div class="detail-item full"><label>路径</label><span>${suite.path || '-'}</span></div>
            <div class="detail-item"><label>特性</label><span>${suite.feature || '-'}</span></div>
            <div class="detail-item"><label>ecloud分支</label><span>${suite.ecloud_branch || '-'}</span></div>
            <div class="detail-item"><label>testclaw分支</label><span>${suite.testclaw_branch || '-'}</span></div>
            <div class="detail-item"><label>产品仓库分支</label><span>${suite.testclaw_product_branch || suite.build_info?.testclaw_product_branch || '-'}</span></div>
            <div class="detail-item full"><label>产品仓库地址</label><span>${suite.testclaw_product_url || suite.build_info?.testclaw_product_url || '-'}</span></div>
            <div class="detail-item full"><label>测试框架</label><span>${suite.git_repo || suite.build_info?.git_repo || '-'}</span></div>
            <div class="detail-item"><label>epoch分支</label><span>${suite.epoch_branch || '-'}</span></div>
            <div class="detail-item"><label>并发数</label><span>${suite.concurrency || '-'}</span></div>
            <div class="detail-item"><label>xdist</label><span>${suite.xdist || '-'}</span></div>
            <div class="detail-item"><label>运行集合</label><span>${suite.run_set || '-'}</span></div>
            <div class="detail-item full"><label>用例目录</label><span>${suite.catalog || suite.config_catalog || '-'}</span></div>
            <div class="detail-item"><label>CPU类型</label><span>${suite.config_cpu_type || suite.cpu_type || '-'}</span></div>
            <div class="detail-item"><label>TL级别</label><span>${suite.config_tlx_tag || suite.tlx_tag || '-'}</span></div>
            <div class="detail-item full"><label>环境</label><span>${(suite.env_ip || suite.env_version || suite.config_env_version) ? (suite.env_ip || suite.env_version || suite.config_env_version).split(/[,\s]+/).filter(p => /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p)).map(ip => `<span class="env-tag">${ip}</span>`).join('') : '-'}</span></div>
            <div class="detail-item full"><label>定时任务</label>
                <span>${formatTimedTasksForDetail(suite.timed_tasks)}</span>
                <div style="margin-top:8px">
                    <button class="btn btn-secondary" onclick="closeDetailModal(); batchSelectedIds=[${suite.id}]; openBatchTimedTasksModal();" style="padding:5px 12px;font-size:12px">编辑定时任务</button>
                </div>
            </div>
            <div class="detail-item full"><label>责任人</label><span>${suite.tester || '-'}</span></div>
            <div class="detail-item"><label>状态</label><span class="st ${getStatusClass(suite.status)}">${suite.status || '-'}</span></div>
            <div class="detail-item"><label>进度</label><span>${suite.progress || 0}% (${suite.success_rate || '0%'})</span></div>
            <div class="detail-item"><label>最近执行时间</label><span>${suite.last_execution_time ? new Date(suite.last_execution_time).toLocaleString('zh-CN') : '-'}</span></div>
            <div class="detail-item"><label>问题数</label><span style="color:${(suite.issue_count || 0) > 0 ? 'var(--r)' : 'var(--g)'};cursor:pointer" onclick="viewPipelineFailures('${suite.pipeline_id}')">${suite.issue_count || 0}</span></div>
            <div class="detail-item full"><label>描述</label><span>${suite.desc || suite.config_description || '-'}</span></div>
        </div>
    `;

    modal.classList.add('show');
}

// ==================== 流水线配置Tab ====================

/**
 * 加载流水线配置筛选选项
 */
async function loadPipelineConfigOptions() {
    try {
        const result = await api.get('/api/pipeline-configs/options');
        if (result) {
            // 版本
            const versionSelect = document.getElementById('config-version-filter');
            if (versionSelect && result.versions) {
                versionSelect.innerHTML = '<option value="">全部</option>' +
                    result.versions.map(v => `<option value="${v}">${v}</option>`).join('');
            }
            // 分类
            const catalogSelect = document.getElementById('config-catalog-filter');
            if (catalogSelect && result.catalogs) {
                catalogSelect.innerHTML = '<option value="">全部</option>' +
                    result.catalogs.map(c => `<option value="${c}">${c}</option>`).join('');
            }
        }
    } catch (e) {
        console.error('加载配置选项失败:', e);
    }
}


/**
 * 加载流水线配置列表
 */
async function loadPipelineConfigs() {
    try {
        const version = document.getElementById('config-version-filter')?.value || '';
        const catalog = document.getElementById('config-catalog-filter')?.value || '';
        const name = document.getElementById('config-name-filter')?.value || '';
        const is_active = document.getElementById('config-active-filter')?.value || '';

        const params = new URLSearchParams({ limit: 10000 });
        if (version) params.append('version', version);
        if (catalog) params.append('catalog', catalog);
        if (name) params.append('pipeline_name', name);
        if (is_active) params.append('is_active', is_active);

        const result = await api.get(`/api/pipeline-configs?${params.toString()}`);
        const configData = (result.data || []).map(row => ({
            ...row,
            is_active_str: row.is_active ? '启用' : '禁用',
            env_ips_str: (row.env_ips || []).join(', ')
        }));

        if (configData.length === 0) {
            const countEl = document.getElementById('config-count');
            if (countEl) countEl.textContent = '共 0 条';
            return;
        }

        const countEl = document.getElementById('config-count');
        if (countEl) countEl.textContent = `共 ${result.total || configData.length} 条`;

        if (!configSmartTable) {
            // 确保容器存在（config-table-body 可能在 app.html 中不存在）
            const container = document.getElementById('pipeline-table-container');
            if (container && !document.getElementById('config-table-body')) {
                container.innerHTML = '<div class="table-container"><table class="data-table"><thead><tr></tr></thead><tbody id="config-table-body"></tbody></table></div>';
            }
            configSmartTable = new SmartTable({
                containerId: 'config-table-body',
                columns: CONFIG_COLUMNS.map(col => ({
                    key: col.key,
                    label: col.label,
                    sortable: col.sortable,
                    filterable: col.filterable,
                    filterType: col.filterType || 'text',
                    getValue: (row) => {
                        switch (col.key) {
                            case 'env_ips': return row.env_ips_str || '';
                            case 'is_active': return row.is_active_str || '';
                            default: return row[col.key] ?? '';
                        }
                    },
                    getOptions: col.filterable && (col.filterType || 'text') !== 'text'
                        ? (allData) => {
                            const vals = [...new Set(allData.map(r => {
                                switch (col.key) {
                                    case 'is_active': return r.is_active_str;
                                    default: return r[col.key] ?? '';
                                }
                            }).filter(v => v !== '' && v !== '-'))];
                            return vals.sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
                        }
                        : undefined,
                    filterLabels: col.key === 'is_active' ? { '启用': '✓ 启用', '禁用': '○ 禁用' } : undefined
                })),
                data: configData,
                pageSize: 20,
                showIndex: true,
                renderCell: (row, col, idx) => {
                    switch (col.key) {
                        case 'pipeline_name':
                            return `<td style="padding:12px;font-size:13px"><strong>${escapeHtml(row.pipeline_name)}</strong></td>`;
                        case 'env_ips':
                            return `<td style="padding:12px">${(row.env_ips || []).map(ip => `<span style="display:inline-block;background:var(--bd);padding:2px 6px;margin:2px;border-radius:4px;font-size:12px">${escapeHtml(ip)}</span>`).join('')}</td>`;
                        case 'description':
                            return `<td style="padding:12px;max-width:150px;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(row.description || '')}">${escapeHtml(row.description || '-')}</td>`;
                        case 'is_active': {
                            const cls = row.is_active ? 'success' : 'failed';
                            const text = row.is_active_str;
                            return `<td><span class="st ${cls}">${text}</span></td>`;
                        }
                        case 'sync_time':
                            return `<td style="padding:12px;font-size:12px">${row.sync_time ? formatDate(row.sync_time) : '-'}</td>`;
                        case 'actions':
                            return `<td style="padding:12px"><button class="action-btn" onclick="editPipelineConfig(${row.id})">编辑</button></td>`;
                        default: return `<td style="padding:12px">${escapeHtml(String(row[col.key] ?? '-'))}</td>`;
                    }
                }
            });
        } else {
            configSmartTable.setData(configData);
        }
    } catch (e) {
        const tbody = document.getElementById('config-table-body');
        if (tbody) tbody.innerHTML = `<tr><td colspan="8" class="empty">加载失败: ${e.message}</td></tr>`;
    }
}

/**
 * 编辑流水线配置弹窗
 */
async function editPipelineConfig(id) {
    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    try {
        const result = await api.get(`/api/pipeline-configs/${id}`);

        title.textContent = '编辑流水线配置';
        body.innerHTML = `
            <div class="detail-grid">
                <div class="detail-item full"><label>流水线名称</label><input type="text" id="edit-config-name" value="${escapeHtml(result.pipeline_name)}" style="width:100%"></div>
                <div class="detail-item full"><label>环境IP列表</label><input type="text" id="edit-config-env-ips" value="${(result.env_ips || []).join(', ')}" placeholder="多个IP用逗号分隔" style="width:100%"></div>
                <div class="detail-item"><label>分类</label><input type="text" id="edit-config-catalog" value="${result.catalog || ''}"></div>
                <div class="detail-item"><label>版本</label><input type="text" id="edit-config-version" value="${result.version || ''}"></div>
                <div class="detail-item"><label>ecloud分支</label><input type="text" id="edit-config-branch" value="${result.ecloud_branch || ''}"></div>
                <div class="detail-item"><label>状态</label>
                    <select id="edit-config-active">
                        <option value="1" ${result.is_active ? 'selected' : ''}>启用</option>
                        <option value="0" ${!result.is_active ? 'selected' : ''}>禁用</option>
                    </select>
                </div>
                <div class="detail-item full"><label>描述</label><textarea id="edit-config-desc" style="width:100%;height:60px">${result.description || ''}</textarea></div>
            </div>
            <div style="margin-top:16px;text-align:right">
                <dfx-button onclick="closeDetailModal()" data-kind="default" data-label="取消"></dfx-button>
                <button class="btn btn-primary" onclick="savePipelineConfig(${id})">保存</button>
            </div>
        `;
        modal.classList.add('show');
    } catch (e) {
        showToast('获取配置失败: ' + e.message, 'error');
    }
}

/**
 * 保存流水线配置
 */
async function savePipelineConfig(id) {
    const name = document.getElementById('edit-config-name').value;
    const envIps = document.getElementById('edit-config-env-ips').value.split(',').map(ip => ip.trim()).filter(ip => ip);
    const catalog = document.getElementById('edit-config-catalog').value;
    const version = document.getElementById('edit-config-version').value;
    const ecloudBranch = document.getElementById('edit-config-branch').value;
    const isActive = document.getElementById('edit-config-active').value === '1';
    const description = document.getElementById('edit-config-desc').value;

    try {
        await api.put(`/api/pipeline-configs/${id}`, {
            pipeline_name: name,
            env_ips: envIps,
            catalog,
            version,
            ecloud_branch: ecloudBranch,
            is_active: isActive,
            description
        });
        showToast('保存成功', 'success');
        closeDetailModal();
        loadPipelineConfigs(pipelineConfigPage);
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
    }
}


/**
 * 导入流水线配置
 */
async function importPipelineConfigs() {
    const jsonText = document.getElementById('import-json').value;
    const mode = document.getElementById('import-mode').value;

    if (!jsonText.trim()) {
        showToast('请输入JSON数据', 'error');
        return;
    }

    try {
        const configMap = JSON.parse(jsonText);
        const configs = Object.values(configMap);

        const result = await api.post('/api/pipeline-configs/batch', { configs, mode });

        showToast(`导入完成: 成功${result.successCount}条, 失败${result.failedCount}条`, result.failedCount > 0 ? 'warning' : 'success');

        if (result.errors && result.errors.length > 0) {
            console.error('导入错误:', result.errors);
        }

        closeDetailModal();
        loadPipelineConfigOptions();
        loadPipelineConfigs();
    } catch (e) {
        showToast('导入失败: ' + e.message, 'error');
    }
}

// ==================== 环境流水线Tab ====================


/**
 * 加载环境流水线全部数据（客户端过滤/排序/分页）
 */
let pipelineEnvironmentViewsLoaded = false;
let pipelineEnvironmentViewsRequest = null;

function loadPipelineEnvironmentViews(refresh = false) {
    if (!refresh && pipelineEnvironmentViewsLoaded) return;
    return loadEnvPipelines();
}

function loadEnvPipelines() {
    if (!pipelineEnvironmentViewsRequest) {
        pipelineEnvironmentViewsRequest = fetchPipelineEnvironmentViews().finally(() => {
            pipelineEnvironmentViewsRequest = null;
        });
    }
    return pipelineEnvironmentViewsRequest;
}

async function fetchPipelineEnvironmentViews() {
    const countEl = document.getElementById('env-pipeline-count');
    const matrixContainer = document.getElementById('env-pipeline-matrix-container');
    const overviewContainer = document.getElementById('env-pipeline-overview');

    if (matrixContainer) {
        matrixContainer.innerHTML = '<div class="loading" style="text-align:center;padding:40px"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';
    }

    try {
        // 加载全部数据，用大limit替代服务端分页
        const result = await api.get('/api/env-pipelines?limit=10000');

        envPipelineAllData = result.data || [];

        if (countEl) countEl.textContent = `${envPipelineAllData.length} 个环境`;

        // 流水线总览 Tab（时段对比 + 环境概览卡 + 时间轴）
        renderEnvPipelineView();
        // 环境流水线 Tab（矩阵 + 视角切换）
        renderEnvPipelineMatrix();
        pipelineEnvironmentViewsLoaded = true;
    } catch (e) {
        pipelineEnvironmentViewsLoaded = false;
        const errorMsg = `<div class="empty" style="text-align:center;padding:40px;color:var(--r)">加载失败：${escapeHtml(e.message)}</div>`;
        if (matrixContainer) matrixContainer.innerHTML = errorMsg;
        if (overviewContainer) overviewContainer.innerHTML = errorMsg;
    }
}

/**
 * 渲染流水线总览 Tab（时段对比 + 环境概览卡 + 时间轴）
 */
function renderEnvPipelineView() {
    renderEnvPipelineOverview();
    renderEnvPipelineSummary();
    renderEnvPipelineTimeline();
}

// ==================== 流水线总览 - 测试场景执行情况 ====================

let sceneExecutionStatsData = null;
let sceneTimedTasksSummaryData = null;

/**
 * 格式化相对时间
 */
function formatRelativeTime(timeStr) {
    if (!timeStr) return '';
    const t = new Date(timeStr).getTime();
    if (isNaN(t)) return timeStr;
    const diff = Date.now() - t;
    if (diff < 60 * 1000) return '刚刚';
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + ' 分钟前';
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + ' 小时前';
    if (diff < 30 * 24 * 60 * 60 * 1000) return Math.floor(diff / 86400000) + ' 天前';
    return new Date(t).toLocaleDateString('zh-CN');
}


/**
 * 解析环境 IP 输入（支持逗号/空格/换行分隔）
 */
function parseEnvIpsInput(text) {
    return (text || '').split(/[\s,，;；\n\r]+/).map(s => s.trim()).filter(Boolean);
}

/**
 * 提交场景环境配置
 */
async function submitSceneEnvIps(sceneId) {
    const text = document.getElementById('scene-env-ips-input').value;
    const envs = parseEnvIpsInput(text);
    const envsStr = envs.join(',');

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '保存中...';

    try {
        const result = await api.patch(`/api/test-scenes/${sceneId}/env-ips`, { env_ips: envsStr });
        if (result.error) {
            showToast('保存失败: ' + result.error, 'error');
            return;
        }
        // 更新本地缓存
        const scene = testScenesData.find(s => s.id === sceneId);
        if (scene) scene.env_ips = envs;
        showToast(`场景环境已保存：${envs.length} 个环境`, 'success');
        closeBatchEditModal();
        // 重新渲染场景卡片
        if (typeof renderSceneCards === 'function') renderSceneCards();
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '保存';
    }
}

// ==================== 环境流水线 Tab（环境视角矩阵）====================

/**
 * 渲染环境流水线矩阵（环境视角 SmartTable）
 */
function renderEnvPipelineMatrix() {
    const container = document.getElementById('env-pipeline-matrix-container');
    if (!container) return;
    renderEnvPipelineMatrixEnvView(container);
}

/**
 * 环境视角矩阵：行=环境，列出每个环境跑了哪些流水线
 */
function renderEnvPipelineMatrixEnvView(container) {
    if (!envPipelineAllData || envPipelineAllData.length === 0) {
        container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--t2)">暂无数据</div>';
        return;
    }

    // 收集所有流水线（行维度参考）按名称排序
    const allPipelineNames = Array.from(new Set(envPipelineAllData.flatMap(r => (r.pipelines || []).map(p => p.name)))).sort();
    const pipelineIndex = new Map(allPipelineNames.map((n, i) => [n, i]));

    // 每个环境一行卡片，列出关联的流水线徽章（IP+状态+时间）
    const rows = envPipelineAllData.map(envRow => {
        const stats = { pass: 0, fail: 0, run: 0, pending: 0, notRun: 0 };
        const pipelineStatusMap = new Map(); // pipeline_name -> {status, time, inRange}
        (envRow.pipelines || []).forEach(p => {
            const builds = p.recent_builds || (p.last_execution_time ? [{ status: p.status, last_execution_time: p.last_execution_time }] : []);
            const latest = builds[0] || {};
            const t = latest.last_execution_time ? new Date(latest.last_execution_time) : null;
            const inRange = t && _envPipelineInTimeRange(latest.last_execution_time, envPipelineTimeRange);
            if (!inRange) {
                stats.notRun++;
                pipelineStatusMap.set(p.name, { status: latest.status || p.status, time: latest.last_execution_time || p.last_execution_time, inRange: false });
                return;
            }
            const s = (latest.status || '').toLowerCase();
            if (s === 'success' || s === 'completed') stats.pass++;
            else if (s === 'failed' || s === 'failure' || s === 'fail' || s === 'breakoff') stats.fail++;
            else if (s === 'running' || s === 'in_progress' || s === 'ongoing') stats.run++;
            else if (s === 'pending' || s === 'queued' || s === 'preparing') stats.pending++;
            else stats.notRun++;
            pipelineStatusMap.set(p.name, { status: latest.status || p.status, time: latest.last_execution_time, inRange: true });
        });
        return {
            env_ip: envRow.env_ip,
            env_type: envRow.env_type || '-',
            version: envRow.version || '-',
            product: envRow.product || '-',
            purpose: envRow.purpose || '-',
            status: envRow.status || 'unknown',
            pipelines: envRow.pipelines || [],
            stats,
            pipelineStatusMap,
            totalPipelines: (envRow.pipelines || []).length,
            runPipelines: Array.from(pipelineStatusMap.values()).filter(v => v.inRange).length
        };
    });

    // 按失败数降序排
    rows.sort((a, b) => b.stats.fail - a.stats.fail || b.runPipelines - a.runPipelines);

    const rangeLabel = { today: '今天', yesterday: '昨天', '7days': '最近 7 天' }[envPipelineTimeRange] || '今天';

    // 概览条
    const totalEnvs = rows.length;
    const totalPipelines = allPipelineNames.length;
    const totalFailed = rows.reduce((s, r) => s + r.stats.fail, 0);
    const overviewHtml = `
        <div style="display:flex;gap:14px;padding:10px 16px;border:1px solid var(--bd);border-radius:10px;background:var(--surface);font-size:12px;margin-bottom:14px;flex-wrap:wrap;align-items:baseline">
            <span><span style="color:var(--c);font-weight:600;font-size:16px;font-variant-numeric:tabular-nums">${totalEnvs}</span> <span style="color:var(--t2)">个环境</span></span>
            <span style="color:var(--bd)">|</span>
            <span><span style="color:var(--c);font-weight:600;font-size:16px;font-variant-numeric:tabular-nums">${totalPipelines}</span> <span style="color:var(--t2)">条流水线</span></span>
            <span style="color:var(--bd)">|</span>
            <span><span style="color:var(--r);font-weight:600;font-size:16px;font-variant-numeric:tabular-nums">${totalFailed}</span> <span style="color:var(--t2)">个失败</span></span>
            <span style="color:var(--bd)">|</span>
            <span style="color:var(--t2)">${rangeLabel} · 流水线徽章颜色对应状态（绿=通过 红=失败 蓝=执行中 橙=待执行 灰=未触发）</span>
        </div>
    `;

    const cards = rows.map(r => {
        const pipelineBadges = (r.pipelines || []).map(p => {
            const status = r.pipelineStatusMap.get(p.name);
            const inRange = status && status.inRange;
            const s = (status?.status || '').toLowerCase();
            let color = 'var(--t2)';
            let label = '未触发';
            if (inRange) {
                if (s === 'success' || s === 'completed') { color = 'var(--g)'; label = '通过'; }
                else if (s === 'failed' || s === 'failure' || s === 'fail' || s === 'breakoff') { color = 'var(--r)'; label = '失败'; }
                else if (s === 'running' || s === 'in_progress' || s === 'ongoing') { color = '#3b82f6'; label = '执行中'; }
                else if (s === 'pending' || s === 'queued' || s === 'preparing') { color = 'var(--o)'; label = '待执行'; }
                else { color = 'var(--t2)'; label = status?.status || '-'; }
            } else if (status && status.status) {
                color = 'rgba(139,148,158,0.6)';
                label = '未触发';
            }
            const tm = status?.time ? new Date(status.time) : null;
            const tmStr = tm ? `${String(tm.getMonth() + 1).padStart(2, '0')}/${String(tm.getDate()).padStart(2, '0')} ${String(tm.getHours()).padStart(2, '0')}:${String(tm.getMinutes()).padStart(2, '0')}` : '';
            return `<span title="${escapeHtml(p.name)} · ${label} · ${tmStr || '-'}" style="display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid ${color};border-radius:6px;font-size:11px;background:${inRange ? 'rgba(0,212,255,0.04)' : 'transparent'}">
                <span style="width:6px;height:6px;border-radius:50%;background:${color};flex-shrink:0"></span>
                <span style="color:var(--c);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:200px">${escapeHtml(p.name)}</span>
                ${inRange ? `<span style="color:${color}">${label}</span><span style="color:var(--t2);font-size:10px">${tmStr}</span>` : `<span style="color:var(--t2)">${label}</span>`}
            </span>`;
        }).join(' ');

        const hasFail = r.stats.fail > 0;
        const borderColor = hasFail ? 'rgba(239,68,68,0.4)' : 'var(--bd)';
        const hoverColor = hasFail ? 'var(--r)' : 'var(--c)';

        const statusChip = r.status === 'idle'
            ? '<span style="color:var(--g)">● 空闲</span>'
            : r.status === 'running'
            ? '<span style="color:#3b82f6">● 在跑</span>'
            : r.status === 'error'
            ? '<span style="color:var(--r)">● 异常</span>'
            : '<span style="color:var(--t2)">● 未知</span>';

        return `
        <div style="background:var(--surface);border:1px solid ${borderColor};border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;transition:border-color .15s"
             onmouseover="this.style.borderColor='${hoverColor}'" onmouseout="this.style.borderColor='${borderColor}'">
            <div style="display:flex;justify-content:space-between;align-items:baseline;gap:6px">
                <span style="font-size:13px;color:var(--c);font-weight:600;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1" title="${escapeHtml(r.env_ip)}">${escapeHtml(r.env_ip)}</span>
                <span style="font-size:11px;color:var(--t2);flex-shrink:0;display:flex;gap:6px;align-items:baseline">
                    ${statusChip}
                    ${r.product && r.product !== '-' ? `<span>${escapeHtml(r.product)}</span>` : ''}
                    ${r.version && r.version !== '-' ? `<span>v${escapeHtml(r.version)}</span>` : ''}
                </span>
            </div>
            <div style="display:flex;align-items:baseline;gap:10px;font-size:11px;font-variant-numeric:tabular-nums;color:var(--t2);flex-wrap:wrap">
                <span title="${rangeLabel} 已触发 ${r.runPipelines}/${r.totalPipelines} 条流水线">
                    触发 <span style="color:var(--c);font-weight:600">${r.runPipelines}</span>/<span style="color:var(--t2)">${r.totalPipelines}</span>
                </span>
                <span style="color:var(--bd)">|</span>
                <span style="color:var(--g)">✓ ${r.stats.pass || 0}</span>
                <span style="color:var(--r)">✕ ${r.stats.fail || 0}</span>
                <span style="color:#3b82f6">⏵ ${r.stats.run || 0}</span>
            </div>
            ${r.purpose && r.purpose !== '-' ? `<div style="font-size:11px;color:var(--t2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(r.purpose)}">使用人: ${escapeHtml(r.purpose)}</div>` : ''}
            <div style="display:flex;flex-wrap:wrap;gap:4px;padding-top:4px;border-top:1px solid var(--bd)">
                ${pipelineBadges || '<span style="font-size:11px;color:var(--t2)">无关联流水线</span>'}
            </div>
        </div>`;
    }).join('');

    const bodyHtml = `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:8px">
            ${cards}
        </div>
    `;

    container.innerHTML = overviewHtml + bodyHtml;
}


// 时间范围选择: 'today' | 'yesterday' | '7days'
let envPipelineTimeRange = 'today';

/**
 * 设置时间范围
 */
function setEnvPipelineTimeRange(range) {
    envPipelineTimeRange = range;
    envPipelineSummaryExpanded = false; // 切换时段时重置折叠状态

    // 重新渲染两个 Tab 的内容
    renderEnvPipelineOverview();
    renderEnvPipelineSummary();
    renderEnvPipelineTimeline();
    renderEnvPipelineMatrix();

    ['today', 'yesterday', '7days'].forEach(key => {
        document.getElementById(`env-matrix-btn-${key}`)?.setAttribute('aria-pressed', String(key === range));
    });
}

// ==================== 环境流水线 - 新版时间维度视图 ====================

/**
 * 工具：按所选时间范围过滤 last_execution_time
 */
function _envPipelineInTimeRange(timeStr, range) {
    if (!timeStr) return false;
    const t = new Date(timeStr);
    if (isNaN(t.getTime())) return false;
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const startYesterday = new Date(startToday.getTime() - 86400000);
    const start7Days = new Date(startToday.getTime() - 6 * 86400000); // 含今天
    if (range === 'today') return t >= startToday && t < new Date(startToday.getTime() + 86400000);
    if (range === 'yesterday') return t >= startYesterday && t < startToday;
    if (range === '7days') return t >= start7Days;
    return false;
}

/**
 * 工具：统计单个环境在所选时间范围内的流水线执行状态
 * 数据源：后端返回的 pipeline.recent_builds（最近 30 天全部 build 记录）
 */
function _envPipelineStats(row, range) {
    let pass = 0, fail = 0, run = 0, pending = 0, notStart = 0;
    let countedBuilds = 0;
    const allPipelines = row.pipelines || [];
    const activePipelines = allPipelines.filter(p => p.is_active !== false);
    // 统计所有流水线（含禁用）的执行/通过/失败，反映真实环境负载
    allPipelines.forEach(p => {
        const builds = p.recent_builds || (p.last_execution_time ? [{ status: p.status, last_execution_time: p.last_execution_time }] : []);
        if (builds.length === 0) {
            notStart++;
            return;
        }
        let inRangeCount = 0;
        builds.forEach(b => {
            if (!_envPipelineInTimeRange(b.last_execution_time, range)) return;
            inRangeCount++;
            countedBuilds++;
            const s = (b.status || '').toLowerCase();
            if (s === 'success' || s === 'completed' || s === '已完成') pass++;
            else if (s === 'running' || s === 'in_progress' || s === '执行中' || s === 'ongoing') run++;
            else if (s === 'failed' || s === 'failure' || s === '失败' || s === 'fail' || s === 'breakoff') fail++;
            else if (s === 'pending' || s === 'queued' || s === '待执行' || s === 'preparing') pending++;
            else notStart++;
        });
        if (inRangeCount === 0) notStart++;
    });
    return {
        pass, fail, run, pending, notStart,
        total: activePipelines.length,        // 启用流水线数
        totalAssoc: allPipelines.length,      // 关联流水线总数（含禁用）
        totalRuns: countedBuilds              // 实际触发次数（区别于流水线数）
    };
}

/**
 * 渲染顶部时间维度概览：3 个时段对比 + 整体指标
 */
function renderEnvPipelineOverview() {
    const container = document.getElementById('env-pipeline-overview');
    if (!container) return;

    const all = envPipelineAllData || [];

    // 计算三个时段各自的总执行数 / 通过 / 失败
    const ranges = [
        { key: 'today', label: '今天' },
        { key: 'yesterday', label: '昨天' },
        { key: '7days', label: '最近 7 天' }
    ];
    const rangeStats = ranges.map(r => {
        let runs = 0, pass = 0, fail = 0;
        all.forEach(row => {
            (row.pipelines || []).forEach(p => {
                const builds = p.recent_builds || (p.last_execution_time ? [{ status: p.status, last_execution_time: p.last_execution_time }] : []);
                builds.forEach(b => {
                    if (!_envPipelineInTimeRange(b.last_execution_time, r.key)) return;
                    runs++;
                    const s = (b.status || '').toLowerCase();
                    if (s === 'success' || s === 'completed') pass++;
                    else if (s === 'failed' || s === 'failure' || s === 'fail' || s === 'breakoff') fail++;
                });
            });
        });
        const rate = runs > 0 ? Math.round((pass / runs) * 100) : 0;
        return { ...r, runs, pass, fail, rate };
    });

    // 当前选中时段的统计
    const current = rangeStats.find(r => r.key === envPipelineTimeRange) || rangeStats[0];

    container.innerHTML = `
        <div class="overview-triplet">
            ${rangeStats.map(r => {
                const active = r.key === envPipelineTimeRange;
                return `
                <button type="button" onclick="setEnvPipelineTimeRange('${r.key}')"
                    style="cursor:pointer;text-align:left;padding:14px 16px;border-radius:10px;border:1px solid ${active ? 'var(--c)' : 'var(--bd)'};
                        background:${active ? 'rgba(0,212,255,0.08)' : 'var(--surface)'};transition:all .15s">
                    <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px">
                        <span style="font-size:13px;color:var(--t2);font-weight:500">${r.label}</span>
                        ${active ? '<span style="font-size:10px;color:var(--c);letter-spacing:.5px">当前视图</span>' : ''}
                    </div>
                    <div style="display:flex;align-items:baseline;gap:14px;font-variant-numeric:tabular-nums">
                        <div>
                            <div style="font-size:28px;font-weight:600;color:var(--c);line-height:1">${r.runs}</div>
                            <div style="font-size:11px;color:var(--t2);margin-top:4px">执行次数</div>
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
        <div style="display:flex;gap:16px;padding:12px 16px;border:1px solid var(--bd);border-radius:10px;background:var(--surface);font-size:12px;color:var(--t2);margin-bottom:16px">
            <span>环境数 <strong style="color:var(--c)">${all.length}</strong></span>
            <span style="color:var(--bd)">|</span>
            <span>当前时段执行 <strong style="color:var(--c)">${current.runs}</strong> 次</span>
            <span style="color:var(--bd)">|</span>
            <span>通过 <strong style="color:var(--g)">${current.pass}</strong></span>
            <span style="color:var(--bd)">|</span>
            <span>失败 <strong style="color:var(--r)">${current.fail}</strong></span>
            <span style="color:var(--bd)">|</span>
            <span>通过率 <strong style="color:${current.rate >= 80 ? 'var(--g)' : current.rate >= 50 ? 'var(--o)' : 'var(--r)'}">${current.rate}%</strong></span>
        </div>
    `;
}

/**
 * 渲染每个环境的统计卡片（按所选时间范围）
 * - 按当前时段失败数降序，问题环境排前
 * - 默认折叠显示前 12 个，避免 40 环境把时间轴挤到很下面
 */
let envPipelineSummaryExpanded = false;
const ENV_PIPELINE_SUMMARY_PREVIEW = 12;

function renderEnvPipelineSummary() {
    const container = document.getElementById('env-pipeline-summary');
    if (!container) return;

    const all = envPipelineAllData || [];
    if (all.length === 0) {
        container.innerHTML = '<div style="text-align:center;padding:40px;color:var(--t2);border:1px solid var(--bd);border-radius:10px">暂无环境数据</div>';
        return;
    }

    const rangeLabel = { today: '今天', yesterday: '昨天', '7days': '最近 7 天' }[envPipelineTimeRange];

    // 计算每个环境的统计 + 排序键（失败数降序，并列时按总执行数降序）
    const withStats = all.map(row => ({ row, stats: _envPipelineStats(row, envPipelineTimeRange) }));
    withStats.sort((a, b) => {
        if (b.stats.fail !== a.stats.fail) return b.stats.fail - a.stats.fail;
        const aRun = a.stats.pass + a.stats.fail + a.stats.run + a.stats.pending;
        const bRun = b.stats.pass + b.stats.fail + b.stats.run + b.stats.pending;
        return bRun - aRun;
    });

    const visible = envPipelineSummaryExpanded
        ? withStats
        : withStats.slice(0, ENV_PIPELINE_SUMMARY_PREVIEW);

    const cards = visible.map(({ row, stats }) => {
        const totalRun = stats.pass + stats.fail + stats.run + stats.pending;
        const passRate = totalRun > 0 ? Math.round((stats.pass / totalRun) * 100) : 0;
        const passPct = totalRun > 0 ? (stats.pass / totalRun) * 100 : 0;
        const failPct = totalRun > 0 ? (stats.fail / totalRun) * 100 : 0;
        const runPct = totalRun > 0 ? (stats.run / totalRun) * 100 : 0;
        const pendPct = totalRun > 0 ? (stats.pending / totalRun) * 100 : 0;

        // 失败环境用红边突出
        const hasFail = stats.fail > 0;
        const borderColor = hasFail ? 'rgba(239,68,68,0.4)' : 'var(--bd)';
        const hoverColor = hasFail ? 'var(--r)' : 'var(--c)';

        // 完整 hover 说明
        const cardTitle = `${row.env_ip} · ${rangeLabel}\n` +
            `关联流水线总数: ${stats.totalAssoc}（启用 ${stats.total} / 禁用 ${stats.totalAssoc - stats.total}）\n` +
            `时段内已触发: ${totalRun} 次\n` +
            `  ✓ 通过: ${stats.pass}\n` +
            `  ✕ 失败: ${stats.fail}\n` +
            `  ⏵ 执行中: ${stats.run}\n` +
            `  ◷ 待执行: ${stats.pending}\n` +
            `  ○ 未触发: ${stats.notStart}\n` +
            `通过率: ${totalRun > 0 ? passRate + '%' : '无数据'}`;

        return `
        <div title="${escapeHtml(cardTitle)}" onclick="jumpToSuiteListByEnv('${escapeHtml(row.env_ip)}')" style="background:var(--surface);border:1px solid ${borderColor};border-radius:10px;padding:10px 12px;display:flex;flex-direction:column;gap:6px;transition:border-color .15s;cursor:pointer"
             onmouseover="this.style.borderColor='${hoverColor}'" onmouseout="this.style.borderColor='${borderColor}'">
            <div style="display:flex;justify-content:space-between;align-items:baseline;gap:6px">
                <span style="font-size:13px;color:var(--c);font-weight:600;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(row.env_ip)}">${escapeHtml(row.env_ip)}</span>
                <span style="text-align:right">
                    <span style="font-size:18px;font-weight:600;color:var(--c);font-variant-numeric:tabular-nums;line-height:1" title="该环境关联的流水线总数 / 启用数">${stats.total}/${stats.totalAssoc}</span>
                    <div style="font-size:9px;color:var(--t2);margin-top:1px;line-height:1">启用/关联</div>
                </span>
            </div>
            <div style="display:flex;height:6px;border-radius:3px;overflow:hidden;background:rgba(139,148,158,0.15)" title="通过 ${stats.pass} / 失败 ${stats.fail} / 执行中 ${stats.run} / 待执行 ${stats.pending}">
                ${stats.pass > 0 ? `<div style="width:${passPct}%;background:var(--g)"></div>` : ''}
                ${stats.run > 0 ? `<div style="width:${runPct}%;background:#3b82f6"></div>` : ''}
                ${stats.pending > 0 ? `<div style="width:${pendPct}%;background:var(--o)"></div>` : ''}
                ${stats.fail > 0 ? `<div style="width:${failPct}%;background:var(--r)"></div>` : ''}
            </div>
            <div style="display:flex;justify-content:space-between;align-items:baseline;font-size:11px;font-variant-numeric:tabular-nums;color:var(--t2)">
                <span style="display:flex;gap:8px;align-items:baseline">
                    <span title="时段内已触发次数（通过+失败+执行中+待执行）" style="color:var(--c);font-weight:600">触发 ${totalRun}</span>
                    <span title="通过次数"><span style="color:var(--g)">✓</span> ${stats.pass}</span>
                    <span title="失败次数"><span style="color:var(--r)">✕</span> ${stats.fail}</span>
                    <span title="执行中"><span style="color:#3b82f6">⏵</span> ${stats.run}</span>
                </span>
                <span title="通过率 = 通过数 / (通过+失败+执行中+待执行)">
                    <span style="font-size:9px;color:var(--t2);margin-right:2px">通过率</span>
                    <span style="color:${passRate >= 80 ? 'var(--g)' : passRate >= 50 ? 'var(--o)' : 'var(--r)'};font-weight:600">${totalRun > 0 ? passRate + '%' : '—'}</span>
                </span>
            </div>
        </div>`;
    }).join('');

    const hiddenCount = withStats.length - ENV_PIPELINE_SUMMARY_PREVIEW;
    const expandBtn = (!envPipelineSummaryExpanded && hiddenCount > 0)
        ? `<button type="button" onclick="envPipelineSummaryExpanded=true;renderEnvPipelineSummary()" class="btn btn-secondary" style="padding:5px 12px;font-size:12px">展开剩余 ${hiddenCount} 个环境 ▾</button>`
        : (envPipelineSummaryExpanded
            ? `<button type="button" onclick="envPipelineSummaryExpanded=false;renderEnvPipelineSummary()" class="btn btn-secondary" style="padding:5px 12px;font-size:12px">收起 ▴</button>`
            : '');

    container.innerHTML = `
        <div style="display:flex;align-items:baseline;justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:8px">
            <div style="font-size:13px;color:var(--t2);font-weight:500">环境执行概览 · <span style="color:var(--c)">${rangeLabel}</span> · <span style="color:var(--r)">按失败数排序</span></div>
            ${expandBtn}
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:8px">
            ${cards}
        </div>
    `;
}

/**
 * 渲染时间轴：每个环境一行 lane，在所选时段内按 last_execution_time 标记流水线触发位置
 */
function renderEnvPipelineTimeline() {
    const container = document.getElementById('env-pipeline-timeline');
    if (!container) return;

    const all = envPipelineAllData || [];
    if (all.length === 0) {
        container.innerHTML = '';
        return;
    }

    // 计算时间轴范围
    const now = new Date();
    let rangeStart, rangeEnd, ticks, tickFmt, hourSpan;
    if (envPipelineTimeRange === 'today') {
        rangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
        rangeEnd = new Date(rangeStart.getTime() + 86400000);
        hourSpan = 24;
        ticks = Array.from({ length: 7 }, (_, i) => i * 4); // 0,4,8,12,16,20,24
        tickFmt = h => `${String(h).padStart(2, '0')}:00`;
    } else if (envPipelineTimeRange === 'yesterday') {
        rangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
        rangeEnd = new Date(rangeStart.getTime() + 86400000);
        hourSpan = 24;
        ticks = Array.from({ length: 7 }, (_, i) => i * 4);
        tickFmt = h => `${String(h).padStart(2, '0')}:00`;
    } else {
        // 7 天
        rangeStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);
        rangeEnd = new Date(rangeStart.getTime() + 7 * 86400000);
        hourSpan = 24 * 7;
        ticks = Array.from({ length: 7 }, (_, i) => i * 24); // 每天起点
        tickFmt = h => {
            const d = new Date(rangeStart.getTime() + h * 3600000);
            return `${d.getMonth() + 1}/${d.getDate()}`;
        };
    }

    const rangeLabel = { today: '今天 24h', yesterday: '昨天 24h', '7days': '最近 7 天' }[envPipelineTimeRange];

    // 生成时间轴刻度
    const tickPct = 100 / (ticks.length - 1);
    const rulerHtml = `<div style="position:relative;height:18px;margin-bottom:6px">
        ${ticks.map((h, i) => {
            const left = i * tickPct;
            return `<div style="position:absolute;left:${left}%;transform:translateX(-50%);font-size:10px;color:var(--t2);font-variant-numeric:tabular-nums;white-space:nowrap">${tickFmt(h)}</div>`;
        }).join('')}
    </div>`;

    // 每个环境一行 lane
    const lanesHtml = all.map(row => {
        const events = [];
        (row.pipelines || []).forEach(p => {
            const builds = p.recent_builds || (p.last_execution_time ? [{ status: p.status, last_execution_time: p.last_execution_time }] : []);
            builds.forEach(b => {
                if (!b.last_execution_time) return;
                const t = new Date(b.last_execution_time);
                if (isNaN(t.getTime())) return;
                if (t < rangeStart || t >= rangeEnd) return;
                const pct = ((t - rangeStart) / (rangeEnd - rangeStart)) * 100;
                const s = (b.status || '').toLowerCase();
                let color = 'var(--t2)';
                if (s === 'success' || s === 'completed') color = 'var(--g)';
                else if (s === 'failed' || s === 'failure' || s === 'fail' || s === 'breakoff') color = 'var(--r)';
                else if (s === 'running' || s === 'in_progress' || s === 'ongoing') color = '#3b82f6';
                else if (s === 'pending' || s === 'queued' || s === 'preparing') color = 'var(--o)';
                events.push({ pct, color, name: p.name, status: b.status, time: b.last_execution_time });
            });
        });

        // 按 1% 桶聚合同位置事件，点大小随聚集量变化
        const grouped = {};
        events.forEach(e => {
            const key = Math.round(e.pct);
            if (!grouped[key]) grouped[key] = { pct: e.pct, color: e.color, items: [] };
            grouped[key].items.push(e);
        });
        const groupedArr = Object.values(grouped);

        const dotsHtml = groupedArr.map(g => {
            const tip = g.items.map(it => {
                const t = new Date(it.time);
                const tm = `${String(t.getMonth() + 1).padStart(2, '0')}/${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
                return `${escapeHtml(it.name)} · ${tm} · ${it.status || '-'}`;
            }).join('\\n');
            // 点大小：1=8px, 2=10px, 3+=12px
            const size = g.items.length >= 3 ? 12 : g.items.length === 2 ? 10 : 8;
            const countTag = g.items.length > 1 ? `<span style="position:absolute;top:-12px;left:50%;transform:translateX(-50%);font-size:9px;color:var(--t2);font-variant-numeric:tabular-nums">×${g.items.length}</span>` : '';
            return `<div title="${tip}" style="position:absolute;left:${g.pct}%;top:50%;transform:translate(-50%,-50%);width:${size}px;height:${size}px;border-radius:50%;background:${g.color};box-shadow:0 0 0 2px var(--bg);cursor:pointer">${countTag}</div>`;
        }).join('');

        const stats = _envPipelineStats(row, envPipelineTimeRange);
        const totalRun = stats.pass + stats.fail + stats.run + stats.pending;
        const hasFail = stats.fail > 0;

        return `
        <div style="display:grid;grid-template-columns:130px 1fr 56px;gap:8px;align-items:center;padding:4px 0;border-bottom:1px solid var(--bd)">
            <div style="font-size:11px;color:${hasFail ? 'var(--r)' : 'var(--c)'};font-weight:500;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(row.env_ip)}">${escapeHtml(row.env_ip)}</div>
            <div style="position:relative;height:20px;background:rgba(139,148,158,0.06);border-radius:3px">
                ${dotsHtml || '<div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:10px;color:var(--t2)">无触发</div>'}
            </div>
            <div style="text-align:right;font-size:10px;color:var(--t2);font-variant-numeric:tabular-nums">
                ${totalRun > 0 ? `<span style="color:var(--g)">${stats.pass}</span>/<span style="color:var(--r)">${stats.fail}</span>` : '—'}
            </div>
        </div>`;
    }).join('');

    // 顶部时段繁忙热力条：把整个时段切成 N 个 bin，统计每个 bin 的触发数，颜色越深越繁忙
    const HEAT_BINS = envPipelineTimeRange === '7days' ? 56 : 48; // 7天=56个3h段, 24h=48个30min段
    const heatBinEvents = new Array(HEAT_BINS).fill(0);
    all.forEach(row => {
        (row.pipelines || []).forEach(p => {
            const builds = p.recent_builds || (p.last_execution_time ? [{ status: p.status, last_execution_time: p.last_execution_time }] : []);
            builds.forEach(b => {
                if (!b.last_execution_time) return;
                const t = new Date(b.last_execution_time);
                if (isNaN(t.getTime()) || t < rangeStart || t >= rangeEnd) return;
                const idx = Math.min(HEAT_BINS - 1, Math.floor(((t - rangeStart) / (rangeEnd - rangeStart)) * HEAT_BINS));
                heatBinEvents[idx]++;
            });
        });
    });
    const heatMax = Math.max(1, ...heatBinEvents);
    const heatHtml = heatBinEvents.map((cnt, i) => {
        // 对数尺度 + 5 档离散分档，深浅主题都清晰可辨
        let level;
        if (cnt === 0) level = 0;
        else if (heatMax <= 1) level = 4;
        else {
            const norm = Math.log(cnt + 1) / Math.log(heatMax + 1); // 0~1
            level = Math.min(4, Math.floor(norm * 4) + 1); // 1~4
        }
        // 用 CSS 变量分发，深/浅主题各定义一套 heat-bin 颜色
        const bg = `var(--heat-${level}, rgba(139,148,158,0.12))`;
        const binStart = new Date(rangeStart.getTime() + (i / HEAT_BINS) * (rangeEnd - rangeStart));
        const binEnd = new Date(rangeStart.getTime() + ((i + 1) / HEAT_BINS) * (rangeEnd - rangeStart));
        const fmt = d => envPipelineTimeRange === '7days'
            ? `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:00`
            : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
        return `<div title="${fmt(binStart)} ~ ${fmt(binEnd)} · 触发 ${cnt} 次" style="flex:1;height:100%;background:${bg};border-radius:1px"></div>`;
    }).join('');

    container.innerHTML = `
        <div style="margin-top:20px;padding:14px 16px;border:1px solid var(--bd);border-radius:12px;background:var(--surface)">
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px;flex-wrap:wrap;gap:8px">
                <div style="font-size:14px;color:var(--c);font-weight:600">流水线触发时间轴 · <span style="font-weight:400;color:var(--t2)">${rangeLabel}</span></div>
                <div style="display:flex;gap:12px;font-size:11px;color:var(--t2);flex-wrap:wrap">
                    <span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--g);vertical-align:middle"></span> 通过</span>
                    <span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#3b82f6;vertical-align:middle"></span> 执行中</span>
                    <span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--o);vertical-align:middle"></span> 待执行</span>
                    <span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--r);vertical-align:middle"></span> 失败</span>
                    <span style="color:var(--t2)">点越大 = 同时刻触发越多（×N 标注）</span>
                </div>
            </div>
            <div style="display:grid;grid-template-columns:130px 1fr 56px;gap:8px;align-items:end;margin-bottom:4px">
                <div style="font-size:10px;color:var(--t2)">时段繁忙度</div>
                <div style="display:flex;gap:1px;height:16px;align-items:stretch">${heatHtml}</div>
                <div></div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;font-size:10px;color:var(--t2);margin-bottom:6px">
                <span>少</span>
                <div style="display:flex;gap:2px">
                    ${[0,1,2,3,4].map(l => `<div title="档位 ${l}" style="width:14px;height:10px;background:var(--heat-${l});border-radius:1px;border:1px solid ${l===0 ? 'var(--bd)' : 'transparent'}"></div>`).join('')}
                </div>
                <span>多</span>
                <span style="margin-left:8px;color:var(--t2)">对数分档 · 颜色越深表示该时段触发越频繁</span>
            </div>
            <div style="display:grid;grid-template-columns:130px 1fr 56px;gap:8px;align-items:center;margin-bottom:2px;padding-bottom:4px;border-bottom:1px solid var(--bd);position:sticky;top:0;background:var(--surface);z-index:1">
                <div style="font-size:10px;color:var(--t2)">环境</div>
                <div>${rulerHtml}</div>
                <div style="text-align:right;font-size:10px;color:var(--t2)">通过/失败</div>
            </div>
            <div style="max-height:520px;overflow-y:auto;overflow-x:hidden">
                ${lanesHtml}
            </div>
            <div style="margin-top:8px;font-size:10px;color:var(--t2);text-align:center">悬停彩色点查看流水线名称、触发时间和状态 · ${all.length} 个环境 · ${HEAT_BINS} 个时段</div>
        </div>
    `;
}


/**
 * 显示环境流水线详情弹窗
 */
async function showEnvPipelineDetail(envIp) {
    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    try {
        const result = await api.get(`/api/env-pipelines/${envIp}`);

        // 状态样式
        const statusMap = {
            'idle': { text: '空闲', color: 'var(--g)' },
            'running': { text: '在跑', color: '#3b82f6' },
            'error': { text: '异常', color: 'var(--r)' }
        };
        const status = statusMap[result.status] || { text: result.status || '未知', color: 'var(--t2)' };

        // 按分类显示流水线
        const catalogsHtml = Object.entries(result.catalogs || {}).map(([cat, pipelines]) => `
            <div style="margin-bottom:12px">
                <div style="font-weight:500;color:var(--t2);margin-bottom:6px;font-size:12px">📁 ${cat}</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px">
                    ${pipelines.map(p => `
                        <span style="display:inline-block;background:var(--bg2);padding:4px 10px;border-radius:6px;font-size:12px;border:1px solid var(--bd)">
                            ${escapeHtml(p.name)}
                        </span>
                    `).join('')}
                </div>
            </div>
        `).join('') || '<div style="color:var(--t2)">暂无关联流水线</div>';

        // 执行历史
        const historyHtml = (result.execution_history || []).slice(0, 10).map(h => {
            const statusClass = h.status === 'passed' || h.status === 'success' ? 'success' : 'failed';
            const statusText = h.status === 'passed' || h.status === 'success' ? '✓' : '✗';
            return `
                <tr>
                    <td style="font-size:12px">${h.end_time ? h.end_time.substring(0, 16) : '-'}</td>
                    <td style="font-size:12px">${escapeHtml(h.pipeline_name)}</td>
                    <td style="font-size:12px">${escapeHtml(h.case_name || '-')}</td>
                    <td><span class="st ${statusClass}">${statusText}</span></td>
                </tr>
            `;
        }).join('') || '<tr><td colspan="4" style="color:var(--t2)">暂无执行记录</td></tr>';

        title.textContent = `环境详情: ${envIp}`;
        body.innerHTML = `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px">
                <!-- 左侧：环境信息 -->
                <div style="background:var(--bg2);padding:16px;border-radius:8px">
                    <h4 style="margin:0 0 12px 0;font-size:14px;color:var(--c)">环境信息</h4>
                    <div style="display:grid;gap:8px;font-size:13px">
                        <div><span style="color:var(--t2)">状态：</span><span style="color:${status.color}">● ${status.text}</span></div>
                        <div><span style="color:var(--t2)">产品：</span>${result.product || '-'}</div>
                        <div><span style="color:var(--t2)">用途：</span>${result.purpose || '-'}</div>
                        <div><span style="color:var(--t2)">标签：</span>${result.remark || '-'}</div>
                        <div><span style="color:var(--t2)">负责人：</span>${result.user_info || '-'}</div>
                        <div><span style="color:var(--t2)">流水线：</span>${result.pipeline_count}个</div>
                    </div>
                    <div style="margin-top:12px;display:flex;gap:8px">
                        <button class="btn btn-secondary" onclick="showAddPipelinesToEnvModal('${envIp}')" style="flex:1;padding:6px;font-size:12px">添加流水线</button>
                        <button class="btn btn-secondary" onclick="showEditEnvRemarkModal('${envIp}', '${result.purpose || ''}', '${result.remark || ''}')" style="flex:1;padding:6px;font-size:12px">编辑标签</button>
                    </div>
                </div>

                <!-- 右侧：关联流水线（含禁用，按分类） -->
                <div style="background:var(--bg2);padding:16px;border-radius:8px;max-height:400px;overflow-y:auto">
                    <h4 style="margin:0 0 12px 0;font-size:14px;color:var(--c)">关联流水线（按分类，启用/总数）</h4>
                    ${catalogsHtml}
                </div>
            </div>

            <!-- 执行历史 -->
            <div style="margin-top:16px">
                <h4 style="margin:0 0 12px 0;font-size:14px;color:var(--c)">最近执行记录</h4>
                <table class="data-table" style="font-size:12px">
                    <thead>
                        <tr>
                            <th style="width:140px">时间</th>
                            <th>流水线</th>
                            <th>用例</th>
                            <th style="width:50px">状态</th>
                        </tr>
                    </thead>
                    <tbody>${historyHtml}</tbody>
                </table>
            </div>
        `;
        modal.classList.add('show');
    } catch (e) {
        showToast('获取详情失败: ' + e.message, 'error');
    }
}

/**
 * 显示编辑环境标签弹窗
 */
function showEditEnvRemarkModal(envIp, purpose, remark) {
    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    title.textContent = `编辑环境标签: ${envIp}`;
    body.innerHTML = `
        <div style="margin-bottom:16px">
            <div style="margin-bottom:12px">
                <label style="display:block;margin-bottom:6px;font-weight:500">用途(purpose)</label>
                <input type="text" id="edit-env-purpose" value="${escapeHtml(purpose)}" placeholder="例如：基线验证、性能测试"
                    style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg)">
            </div>
            <div style="margin-bottom:12px">
                <label style="display:block;margin-bottom:6px;font-weight:500">标签(remark)</label>
                <textarea id="edit-env-remark" rows="3" placeholder="环境说明、测试目的等"
                    style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);resize:vertical">${escapeHtml(remark)}</textarea>
            </div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
            <button class="btn btn-secondary" onclick="showEnvPipelineDetail('${envIp}')">取消</button>
            <button class="btn btn-primary" onclick="saveEnvRemark('${envIp}')">保存</button>
        </div>
    `;
}

/**
 * 保存环境标签
 */
async function saveEnvRemark(envIp) {
    const purpose = document.getElementById('edit-env-purpose')?.value || '';
    const remark = document.getElementById('edit-env-remark')?.value || '';

    try {
        await api.put(`/api/env-pipelines/${envIp}`, { purpose, remark });
        showToast('保存成功', 'success');
        showEnvPipelineDetail(envIp);
        loadEnvPipelines();
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
    }
}


// ==================== 批量改环境 ====================

/**
 * 批量改环境弹窗：给一批流水线添加 / 移除 / 覆盖环境 IP。
 *
 * 走 /api/pipelines/batch-edit（add_env/remove_env/overwrite_env），
 * 它改的是 pipeline_config.env_version —— 列表「环境」列真正读取的那一列。
 * 不要再用 /api/pipeline-configs/batch-env：那条链路写的是废弃的 env_ips 列，
 * 改完页面不会有任何变化。
 */
function showBatchEnvModal() {
    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');
    const selectedCount = batchMode ? batchSelectedIds.length : 0;
    const totalCount = testSuiteSuiteAllData.length;

    title.textContent = '批量改环境';
    body.innerHTML = `
        <div style="margin-bottom:16px">
            <div style="margin-bottom:12px">
                <label style="display:block;margin-bottom:6px;font-weight:500">操作类型</label>
                <select id="batch-env-action" style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t)">
                    <option value="add">添加环境（在原有基础上追加）</option>
                    <option value="remove">从原环境移除这些 IP</option>
                    <option value="overwrite">覆盖环境（清空原有，写入新值）</option>
                </select>
            </div>
            <div style="margin-bottom:12px">
                <label style="display:block;margin-bottom:6px;font-weight:500">环境 IP（多个用逗号或换行分隔）</label>
                <textarea id="batch-env-ips" rows="4" placeholder="例如：198.51.100.196,198.51.100.197&#10;覆盖模式下留空 = 清空所有环境"
                    style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);resize:vertical"></textarea>
            </div>
            <div style="margin-bottom:12px">
                <label style="display:block;margin-bottom:6px;font-weight:500">作用范围</label>
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer;margin-bottom:6px">
                    <input type="radio" name="batch-env-scope" value="selected" ${selectedCount > 0 ? 'checked' : 'disabled'}>
                    <span>已勾选的流水线（${selectedCount} 条）</span>
                    ${selectedCount > 0 ? '' : '<span style="color:var(--t3);font-size:12px">先点「批量编辑」勾选流水线</span>'}
                </label>
                <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                    <input type="radio" name="batch-env-scope" value="all" ${selectedCount > 0 ? '' : 'checked'}>
                    <span>当前列表全部流水线（${totalCount} 条）</span>
                </label>
            </div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
            <dfx-button onclick="closeDetailModal()" data-kind="default" data-label="取消"></dfx-button>
            <dfx-button onclick="executeBatchEnvAction()" data-kind="primary" data-label="执行"></dfx-button>
        </div>
    `;
    modal.classList.add('show');
}

/**
 * 执行批量环境操作
 */
async function executeBatchEnvAction() {
    const mode = document.getElementById('batch-env-action').value;
    const ipsText = document.getElementById('batch-env-ips').value;
    const scope = document.querySelector('input[name="batch-env-scope"]:checked')?.value || 'all';

    // 覆盖模式允许留空 = 清空环境
    const values = ipsText.split(/[,\n\s]+/)
        .map(ip => ip.trim())
        .filter(ip => ip && /^[\d.]+$/.test(ip));

    if (values.length === 0 && mode !== 'overwrite') {
        showToast('请输入有效的环境 IP', 'error');
        return;
    }
    if (mode === 'overwrite' && values.length === 0
        && !confirm('确认要清空所选流水线的环境列表？此操作不可撤销。')) return;

    const pipeline_ids = scope === 'selected'
        ? [...batchSelectedIds]
        : testSuiteSuiteAllData.map(row => row.id);
    if (pipeline_ids.length === 0) {
        showToast('没有可操作的流水线', 'error');
        return;
    }
    if (pipeline_ids.length > 50
        && !confirm(`将对 ${pipeline_ids.length} 条流水线执行「${mode === 'add' ? '添加' : mode === 'remove' ? '移除' : '覆盖'}环境」，确认继续？`)) return;

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids,
            action: `${mode}_env`,
            values
        });
        if (result.error) {
            showToast('操作失败: ' + result.error, 'error');
            return;
        }
        const label = mode === 'add' ? '添加' : (mode === 'remove' ? '移除' : '覆盖');
        const succCount = result.success?.length || 0;
        const failCount = result.failed?.length || 0;
        showToast(`${label}环境: 成功 ${succCount} 条，失败 ${failCount} 条`, failCount > 0 ? 'warn' : 'success');
        closeDetailModal();
        if (batchMode) exitBatchMode();
        loadTestSuiteSuiteData(1, true);
    } catch (e) {
        showToast('操作异常: ' + e.message, 'error');
    }
}

/**
 * 显示为环境添加流水线弹窗
 */
async function showAddPipelinesToEnvModal(envIp) {
    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    title.textContent = `为环境 ${envIp} 添加流水线`;
    body.innerHTML = `
        <div style="margin-bottom:16px">
            <div style="margin-bottom:12px">
                <label style="display:block;margin-bottom:6px;font-weight:500">筛选条件</label>
                <div style="display:flex;gap:8px">
                    <select id="add-pipeline-catalog" style="flex:1;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg)">
                        <option value="">全部分类</option>
                    </select>
                    <select id="add-pipeline-version" style="flex:1;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg)">
                        <option value="">全部版本</option>
                    </select>
                    <button class="btn btn-secondary" onclick="loadAvailablePipelinesForEnv('${envIp}')">筛选</button>
                </div>
            </div>
            <div style="margin-bottom:12px">
                <label style="display:block;margin-bottom:6px;font-weight:500">
                    可添加的流水线（已排除已在环境中的流水线）
                    <span id="add-pipeline-count" style="color:var(--t2);font-weight:normal"></span>
                </label>
                <div id="add-pipeline-list" style="max-height:300px;overflow-y:auto;border:1px solid var(--bd);border-radius:6px;padding:8px">
                    <div style="text-align:center;padding:20px;color:var(--t2)">加载中...</div>
                </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:12px">
                <input type="checkbox" id="select-all-available" onchange="toggleSelectAllAvailable()">
                <label for="select-all-available" style="cursor:pointer">全选</label>
                <span style="color:var(--t2);font-size:12px">已选 <span id="selected-count">0</span> 个流水线</span>
            </div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
            <dfx-button onclick="closeDetailModal()" data-kind="default" data-label="取消"></dfx-button>
            <button class="btn btn-primary" onclick="addSelectedPipelinesToEnv('${envIp}')">添加到环境</button>
        </div>
    `;
    modal.classList.add('show');

    // 加载筛选选项
    loadPipelineFilterOptions();

    // 加载可用流水线
    await loadAvailablePipelinesForEnv(envIp);
}

/**
 * 加载流水线筛选选项
 */
async function loadPipelineFilterOptions() {
    try {
        const result = await api.get('/api/pipeline-configs/options');

        const catalogSelect = document.getElementById('add-pipeline-catalog');
        const versionSelect = document.getElementById('add-pipeline-version');

        if (result.catalogs) {
            catalogSelect.innerHTML = '<option value="">全部分类</option>' +
                result.catalogs.map(c => `<option value="${c}">${c}</option>`).join('');
        }
        if (result.versions) {
            versionSelect.innerHTML = '<option value="">全部版本</option>' +
                result.versions.map(v => `<option value="${v}">${v}</option>`).join('');
        }
    } catch (e) {
        console.error('加载筛选选项失败', e);
    }
}

/**
 * 加载可添加到环境的流水线
 */
async function loadAvailablePipelinesForEnv(envIp) {
    const container = document.getElementById('add-pipeline-list');
    const countEl = document.getElementById('add-pipeline-count');
    const catalog = document.getElementById('add-pipeline-catalog')?.value || '';
    const version = document.getElementById('add-pipeline-version')?.value || '';

    container.innerHTML = '<div style="text-align:center;padding:20px">加载中...</div>';

    try {
        const params = new URLSearchParams({ env_ip: envIp });
        if (catalog) params.append('catalog', catalog);
        if (version) params.append('version', version);

        const result = await api.get(`/api/pipelines/available?${params.toString()}`);

        if (countEl) countEl.textContent = `(共 ${result.total} 个)`;

        if (!result.data || result.data.length === 0) {
            container.innerHTML = '<div style="text-align:center;padding:20px;color:var(--t2)">没有可添加的流水线</div>';
            return;
        }

        // 按分类分组显示
        const grouped = result.grouped || {};
        let html = '';
        for (const [cat, pipelines] of Object.entries(grouped)) {
            html += `<div style="margin-bottom:12px">
                <div style="font-weight:500;margin-bottom:6px;color:var(--t2);font-size:12px">${cat}</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px">
                    ${pipelines.map(p => `
                        <label style="display:inline-flex;align-items:center;gap:4px;background:var(--bg2);padding:4px 8px;border-radius:4px;cursor:pointer">
                            <input type="checkbox" class="available-pipeline-cb" value="${p.id}" data-name="${p.pipeline_name}" onchange="updateSelectedCount()">
                            <span style="font-size:12px">${escapeHtml(p.pipeline_name)}</span>
                        </label>
                    `).join('')}
                </div>
            </div>`;
        }

        container.innerHTML = html || '<div style="text-align:center;padding:20px;color:var(--t2)">暂无数据</div>';
    } catch (e) {
        container.innerHTML = `<div style="text-align:center;padding:20px;color:var(--r)">加载失败: ${e.message}</div>`;
    }
}

/**
 * 全选/取消全选
 */
function toggleSelectAllAvailable() {
    const isChecked = document.getElementById('select-all-available').checked;
    document.querySelectorAll('.available-pipeline-cb').forEach(cb => cb.checked = isChecked);
    updateSelectedCount();
}

/**
 * 更新已选数量（同时覆盖「为环境添加流水线」弹窗与流水线树）
 */
function updateSelectedCount() {
    // 「为环境添加流水线」弹窗：可添加流水线列表
    const availableChecked = document.querySelectorAll('.available-pipeline-cb:checked').length;
    const availableTotal = document.querySelectorAll('.available-pipeline-cb').length;
    const availableCountEl = document.getElementById('selected-count');
    if (availableCountEl) availableCountEl.textContent = availableChecked;
    const availableSelectAllEl = document.getElementById('select-all-available');
    if (availableSelectAllEl) {
        availableSelectAllEl.checked = availableTotal > 0 && availableChecked === availableTotal;
        availableSelectAllEl.indeterminate = availableChecked > 0 && availableChecked < availableTotal;
    }

    // 流水线树（编辑场景流水线）
    const countEl = document.getElementById('selected-pipeline-count');
    const selectAllEl = document.getElementById('select-all-pipelines');
    if (!countEl || !selectAllEl) return;

    const count = document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox:checked').length;
    const total = document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox').length;
    countEl.textContent = count;

    // 更新全选状态
    selectAllEl.checked = total > 0 && count === total;
    selectAllEl.indeterminate = count > 0 && count < total;
}

/**
 * 将选中的流水线添加到环境
 */
async function addSelectedPipelinesToEnv(envIp) {
    const checkboxes = document.querySelectorAll('.available-pipeline-cb:checked');
    const pipeline_ids = Array.from(checkboxes).map(cb => parseInt(cb.value));

    if (pipeline_ids.length === 0) {
        showToast('请选择至少一个流水线', 'error');
        return;
    }

    try {
        const result = await api.post(`/api/env-pipelines/${envIp}/pipelines`, {
            pipeline_ids,
            mode: 'add'
        });

        if (result.success) {
            showToast(`添加成功: ${result.successCount}个流水线`, 'success');
            closeDetailModal();
            loadEnvPipelines();
        } else {
            showToast('添加失败', 'error');
        }
    } catch (e) {
        showToast('添加失败: ' + e.message, 'error');
    }
}

// ==================== 同步功能 ====================

/**
 * 同步流水线
 */
async function syncPipelines() {
    const btn = document.getElementById('ts-sync-pipelines-btn') || document.getElementById('dashboard-sync-btn');
    if (!btn) return;
    btn.disabled = true;
    btn.textContent = '⏳ 同步中...';

    try {
        const response = await fetch(`${API_BASE}/api/pipelines/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        const result = await response.json();

        if (result.success) {
            let msg = '同步完成!\n';
            for (const [version, stats] of Object.entries(result.summary || {})) {
                msg += `\n${version}: 获取${stats.fetched}条, 新增${stats.inserted}条, 更新${stats.updated}条, 配置新增${stats.configsInserted}条`;
            }
            showToast(msg, 'success');

            // 清空缓存重新加载
            testSuiteSuiteAllData = [];
            loadTestSuiteSuiteData();
        } else {
            showToast('同步失败: ' + (result.errors?.[0]?.error || '未知错误'), 'error');
        }
    } catch (error) {
        showToast('同步失败: ' + error.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '同步流水线';
    }
}

/**
 * 同步所有流水线的构建
 */
/**
 * 按「默认配置」的规则范围重拉构建：窗口内的构建与用例全部覆盖本地。
 *
 * 这是一次长时间同步请求（实测 210 条流水线 / 并发 4 约 12 分钟），期间服务端不会推任何进度。
 * 所以按钮上要跑计时器，让人看得出"还在动"，而不是以为卡死又点一次。
 */
async function syncAllBuilds() {
    const btn = document.getElementById('ts-sync-builds-btn');
    if (!btn) return;
    const startedAt = Date.now();
    const original = btn.textContent;
    const tick = () => {
        const sec = Math.floor((Date.now() - startedAt) / 1000);
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        btn.textContent = `⏳ 重拉中 ${mm}:${ss}`;
    };
    btn.disabled = true;
    tick();
    const timer = setInterval(tick, 1000);

    try {
        const response = await fetch(`${API_BASE}/api/pipelines/sync-builds`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        const result = await response.json();
        const cost = Math.round((Date.now() - startedAt) / 1000);

        if (result.success) {
            showToast(`重拉完成（${cost} 秒）! 流水线${result.pipelines}个, 新增构建${result.builds}条, 用例${result.cases}条, 失败${result.failures}条`, 'success');
            loadTestSuiteSuiteData(1, true);
        } else {
            showToast('同步失败: ' + (result.errors?.[0]?.error || '未知错误'), 'error');
        }
    } catch (error) {
        showToast('同步失败: ' + error.message, 'error');
    } finally {
        clearInterval(timer);
        btn.disabled = false;
        btn.textContent = original || '同步构建';
    }
}

// ==================== 测试场景Tab ====================

/**
 * 加载测试场景列表
 */
async function loadTestScenes() {
    const container = document.getElementById('scene-container');
    const countEl = document.getElementById('scene-count');

    if (!container) return;

    container.innerHTML = '<div class="loading" style="grid-column:1/-1;text-align:center;padding:40px"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        // 并发拉取场景列表 + 执行统计 + 定时任务摘要（场景卡渲染时需要 stats 与定时任务摘要融合展示）
        const [scenesResponse, statsResponse, timedSummaryResponse] = await Promise.all([
            fetch(`${API_BASE}/api/test-scenes`),
            fetch(`${API_BASE}/api/test-scenes/execution-stats?days=30`).catch(() => null),
            fetch(`${API_BASE}/api/test-scenes/timed-tasks-summary`).catch(() => null)
        ]);

        const result = await scenesResponse.json();
        testScenesData = result.data || [];

        if (statsResponse && statsResponse.ok) {
            try { sceneExecutionStatsData = await statsResponse.json(); }
            catch (e) { sceneExecutionStatsData = { data: [] }; }
        } else {
            sceneExecutionStatsData = { data: [] };
        }

        if (timedSummaryResponse && timedSummaryResponse.ok) {
            try { sceneTimedTasksSummaryData = await timedSummaryResponse.json(); }
            catch (e) { sceneTimedTasksSummaryData = { data: [] }; }
        } else {
            sceneTimedTasksSummaryData = { data: [] };
        }

        // 刷新流水线tab的场景下拉框
        if (suiteSmartTable) {
            suiteSmartTable.filterBarHtml = buildSuiteFilterBarHtml();
            suiteSmartTable.render();
        }

        // 刷新失败分析tab的场景下拉框
        refreshFailSceneFilter();

        if (countEl) countEl.textContent = `共 ${testScenesData.length} 个场景`;

        if (testScenesData.length === 0) {
            container.innerHTML = `
                <div class="scene-empty" style="grid-column:1/-1">
                    <div class="scene-empty-icon">🎯</div>
                    <div class="scene-empty-text">暂无测试场景</div>
                    <dfx-button onclick="openCreateSceneModal()" data-kind="primary" data-label="➕ 创建场景"></dfx-button>
                </div>
            `;
            return;
        }

        container.innerHTML = testScenesData.map(scene => renderSceneCard(scene)).join('');
    } catch (e) {
        container.innerHTML = `<div class="scene-empty" style="grid-column:1/-1;color:var(--r)">加载失败: ${e.message}</div>`;
    }
}

/**
 * 渲染场景卡片上的定时任务摘要区
 * 数据来自 /api/test-scenes/timed-tasks-summary（60s 缓存），含 envs[] + cycle_text + task_count
 */
function renderSceneTimedTaskSummary(sceneId) {
    const summary = (sceneTimedTasksSummaryData?.data || []).find(s => s.scene_id === sceneId);
    if (!summary) return '';

    const envs = Array.isArray(summary.envs) ? summary.envs : [];
    const cycleText = summary.cycle_text || '';
    const taskCount = summary.task_count || 0;

    if (taskCount === 0 && envs.length === 0) {
        return `
            <div style="margin-bottom:10px;padding:8px 10px;background:var(--bg2);border:1px dashed var(--bd);border-radius:8px;font-size:11px;color:var(--t2);text-align:center">
                ⏰ 未配置定时任务
            </div>
        `;
    }

    // 环境列表折叠：超过 3 个时显示前 3 个 + [+N]
    const MAX_ENVS = 3;
    let envsHtml = '';
    if (envs.length > 0) {
        const shown = envs.slice(0, MAX_ENVS);
        const rest = envs.length - MAX_ENVS;
        envsHtml = shown.map(ip => `<span style="font-family:ui-monospace,'SF Mono',monospace;opacity:0.85">${escapeHtml(ip)}</span>`).join('<span style="opacity:0.4;margin:0 4px">·</span>');
        if (rest > 0) {
            envsHtml += `<span style="margin-left:6px;padding:1px 6px;background:var(--bg);border:1px solid var(--bd);border-radius:8px;font-size:10px;color:var(--t2);cursor:help" title="${escapeHtml(envs.slice(MAX_ENVS).join(', '))}">+${rest}</span>`;
        }
    }

    const envsLine = envs.length > 0
        ? `<div style="font-size:11px;color:var(--t2);margin-top:4px;line-height:1.6;word-break:break-all">${envsHtml}</div>`
        : '';

    return `
        <div style="margin-bottom:10px;padding:8px 10px;background:linear-gradient(135deg,rgba(0,212,255,0.04),rgba(79, 143, 207, 0.02));border:1px solid rgba(0,212,255,0.15);border-radius:8px">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
                <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1">
                    <span style="font-size:11px;color:var(--c);font-weight:600">⏰ 定时任务</span>
                    <span style="font-size:11px;color:var(--t);font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${cycleText ? escapeHtml(cycleText) : '未配置周期'}</span>
                </div>
                ${envs.length > 0 ? `<span style="font-size:10px;color:var(--t2);flex-shrink:0;background:var(--bg);padding:2px 8px;border-radius:8px">${envs.length} 个环境</span>` : ''}
            </div>
            ${envsLine}
        </div>
    `;
}

/**
 * 渲染场景卡片
 */
function renderSceneCard(scene) {
    const pipelines = scene.pipelines || [];
    const totalIssueCount = pipelines.reduce((sum, p) => sum + (p.issue_count || 0), 0);

    // 场景启用状态：基于 pipeline_config.is_active 计算
    // 全 1 = 已启用，全 0 = 已禁用，混合 = 部分启用，无流水线 = 未配置
    let sceneStatus = 'no_pipelines';
    if (pipelines.length > 0) {
        const activeCount = pipelines.filter(p => (p.is_active ?? 1) === 1).length;
        if (activeCount === pipelines.length) sceneStatus = 'enabled';
        else if (activeCount === 0) sceneStatus = 'disabled';
        else sceneStatus = 'partial';
    }
    const STATUS_META = {
        enabled: { label: '已启用', color: 'var(--g)', dot: 'var(--g)' },
        disabled: { label: '已禁用', color: 'var(--t2)', dot: 'var(--t2)' },
        partial: { label: '部分启用', color: 'var(--o)', dot: 'var(--o)' },
        no_pipelines: { label: '未配置流水线', color: 'var(--t2)', dot: 'var(--bd)' }
    };
    const statusMeta = STATUS_META[sceneStatus];
    const nextActionLabel = sceneStatus === 'enabled' ? '禁用场景' : '启用场景';
    const nextActionIcon = sceneStatus === 'enabled' ? '⏸' : '▶';
    const nextActionValue = sceneStatus === 'enabled' ? 'disable' : 'enable';
    const canToggle = pipelines.length > 0;

    // 从场景执行统计缓存里取该场景的运行数据
    const execStats = (sceneExecutionStatsData?.data || []).find(s => s.scene_id === scene.id);
    const stats = execStats?.stats;
    const lastExecStr = execStats?.last_execution_time ? formatRelativeTime(execStats.last_execution_time) : '未执行';

    // 通过率环（没有执行数据时显示空环）
    const passRate = stats?.passRate ?? 0;
    const hasStats = stats && stats.total > 0;
    const passRateColor = !hasStats ? 'var(--t2)' : (passRate >= 80 ? 'var(--g)' : passRate >= 50 ? 'var(--o)' : 'var(--r)');
    const r = 22;
    const c = 2 * Math.PI * r;
    const offset = hasStats ? c - (passRate / 100) * c : c;

    // 卡片左侧高亮（通过率低时显眼）
    const cardBorder = hasStats && passRate < 50 ? `1px solid rgba(239,68,68,0.4)` : '1px solid var(--bd)';
    const cardShadow = hasStats && passRate < 50 ? `0 0 0 1px rgba(239,68,68,0.1), 0 4px 12px rgba(239,68,68,0.06)` : 'none';

    return `
        <div class="scene-card" data-scene-id="${scene.id}" style="border:${cardBorder};box-shadow:${cardShadow}">
            <div class="scene-card-header">
                <div class="scene-card-title">
                    <span class="icon">${scene.icon || '🎯'}</span>
                    ${escapeHtml(scene.name)}
                    <span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:${statusMeta.color};padding:2px 8px;background:${statusMeta.color === 'var(--g)' ? 'rgba(34,197,94,0.08)' : statusMeta.color === 'var(--o)' ? 'rgba(249,115,22,0.08)' : 'var(--bg2)'};border-radius:10px;margin-left:6px;font-weight:500">
                        <span style="width:6px;height:6px;border-radius:50%;background:${statusMeta.dot};display:inline-block"></span>
                        ${statusMeta.label}
                    </span>
                </div>
                <div style="display:flex;gap:4px">
                    <button class="action-btn" onclick="openEditSceneModal(${scene.id})" title="编辑" aria-label="编辑"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#pencil"></use></svg></button>
                    <button class="action-btn danger" onclick="deleteScene(${scene.id})" title="删除" aria-label="删除"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#trash"></use></svg></button>
                </div>
            </div>
            <div class="scene-card-desc">${escapeHtml(scene.description || '暂无描述')}</div>

            <!-- 核心统计：流水线数 / 总执行 / 问题数 -->
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin:10px 0">
                <div style="text-align:center;padding:8px 4px;background:var(--bg2);border-radius:8px">
                    <div style="font-size:22px;font-weight:800;color:var(--c);font-variant-numeric:tabular-nums;letter-spacing:-0.03em;line-height:1">${pipelines.length}</div>
                    <div style="font-size:10px;color:var(--t2);margin-top:3px;letter-spacing:0.04em">流水线</div>
                </div>
                <div style="text-align:center;padding:8px 4px;background:var(--bg2);border-radius:8px">
                    <div style="font-size:22px;font-weight:800;color:var(--t);font-variant-numeric:tabular-nums;letter-spacing:-0.03em;line-height:1">${stats?.total ?? 0}</div>
                    <div style="font-size:10px;color:var(--t2);margin-top:3px;letter-spacing:0.04em">总执行</div>
                </div>
                <div style="text-align:center;padding:8px 4px;background:var(--bg2);border-radius:8px">
                    <div style="font-size:22px;font-weight:800;color:${totalIssueCount > 0 ? 'var(--r)' : 'var(--t)'};font-variant-numeric:tabular-nums;letter-spacing:-0.03em;line-height:1">${totalIssueCount}</div>
                    <div style="font-size:10px;color:var(--t2);margin-top:3px;letter-spacing:0.04em">问题数</div>
                </div>
            </div>

            <!-- 通过率环 + 状态数字 -->
            <div style="display:flex;gap:10px;align-items:center;padding:10px;background:linear-gradient(135deg,var(--bg2) 0%,rgba(0,212,255,0.02) 100%);border-radius:8px;margin-bottom:10px">
                <div style="position:relative;width:48px;height:48px;flex-shrink:0">
                    <svg width="48" height="48" style="transform:rotate(-90deg)">
                        <circle cx="24" cy="24" r="${r}" fill="none" stroke="var(--bg)" stroke-width="5"/>
                        <circle cx="24" cy="24" r="${r}" fill="none" stroke="${passRateColor}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${offset}" style="transition:stroke-dashoffset 0.8s cubic-bezier(0.4,0,0.2,1)"/>
                    </svg>
                    <div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1">
                        <div style="font-size:12px;font-weight:800;color:${passRateColor};font-variant-numeric:tabular-nums;letter-spacing:-0.03em">${hasStats ? passRate : '—'}${hasStats ? '<span style="font-size:8px;font-weight:600;opacity:0.7">%</span>' : ''}</div>
                    </div>
                </div>
                <div style="flex:1;min-width:0">
                    <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:4px;font-size:11px;font-variant-numeric:tabular-nums;text-align:center">
                        <div><div style="font-size:13px;font-weight:700;color:var(--g);line-height:1">${stats?.pass ?? 0}</div><div style="font-size:9.5px;color:var(--t2);margin-top:2px">通过</div></div>
                        <div><div style="font-size:13px;font-weight:700;color:var(--r);line-height:1">${stats?.fail ?? 0}</div><div style="font-size:9.5px;color:var(--t2);margin-top:2px">失败</div></div>
                        <div><div style="font-size:13px;font-weight:700;color:var(--o);line-height:1">${stats?.running ?? 0}</div><div style="font-size:9.5px;color:var(--t2);margin-top:2px">执行中</div></div>
                        <div><div style="font-size:13px;font-weight:700;color:var(--t2);line-height:1">${stats?.pending ?? 0}</div><div style="font-size:9.5px;color:var(--t2);margin-top:2px">待执行</div></div>
                    </div>
                    <div style="font-size:10px;color:var(--t2);margin-top:6px;text-align:center;letter-spacing:0.02em">最近 ${lastExecStr}</div>
                </div>
            </div>

            ${renderSceneTimedTaskSummary(scene.id)}

            <div class="scene-card-actions">
                <button class="btn btn-secondary" onclick="openManagePipelinesModal(${scene.id})" title="查看/管理已关联的流水线">管理流水线（${pipelines.length}）</button>
                <button class="btn btn-secondary" onclick="openSceneTimedTasksModal(${scene.id})" title="配置场景级定时任务">⏰ 配置定时任务</button>
                ${canToggle ? `<button class="btn ${sceneStatus === 'enabled' ? 'btn-secondary' : 'btn-primary'}" onclick="toggleScenePipelinesStatus(${scene.id}, '${nextActionValue}')" title="${nextActionLabel}所有流水线">${nextActionIcon} ${nextActionLabel}</button>` : ''}
            </div>
        </div>
    `;
}

/**
 * 切换场景下所有流水线的启用状态（开启/禁用场景）
 * @param {number} sceneId
 * @param {'enable'|'disable'} value
 */
async function toggleScenePipelinesStatus(sceneId, value) {
    const scene = (testScenesData || []).find(s => s.id === sceneId);
    if (!scene) {
        showToast('场景不存在', 'error');
        return;
    }
    const pipelines = scene.pipelines || [];
    if (pipelines.length === 0) {
        showToast('该场景下没有流水线', 'error');
        return;
    }
    const actionLabel = value === 'enable' ? '启用' : '禁用';
    if (!confirm(`确认${actionLabel}场景「${scene.name}」下的 ${pipelines.length} 条流水线？\n\n${actionLabel}后会同步到 CRH，已${actionLabel}的流水线保持不变。`)) {
        return;
    }

    // batch-edit 需要 pipeline_info.id（数字主键）
    const pipelineIds = pipelines.map(p => p.pipeline_info_id).filter(Boolean);
    if (pipelineIds.length === 0) {
        showToast('场景下流水线缺少 pipeline_info_id，无法操作', 'error');
        return;
    }

    try {
        showToast(`正在${actionLabel} ${pipelineIds.length} 条流水线...`, 'info');
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: pipelineIds,
            action: 'update_active',
            values: value
        });
        if (result.error) {
            showToast(`${actionLabel}失败: ${result.error}`, 'error');
            return;
        }
        const succ = result.success?.length || 0;
        const fail = result.failed?.length || 0;
        if (fail > 0) {
            // 逐条列出失败的流水线名称 + 原因，方便用户定位
            const rows = (result.failed || []).map(f => `
                <div style="padding:8px 10px;border-bottom:1px solid var(--bd);background:rgba(244,67,54,.06)">
                    <div style="font-weight:600;color:var(--danger,#e53935)">${escapeHtml(f.name || f.id || '未知流水线')}</div>
                    <div style="font-size:13px;color:var(--muted,#666);margin-top:2px">${escapeHtml(f.error || '未知原因')}</div>
                </div>`).join('');
            const okRows = (result.success || []).map(f => `
                <div style="padding:7px 10px;border-bottom:1px solid var(--bd);color:var(--ok,#43a047)">
                    ✓ ${escapeHtml(f.name || f.id || '未知流水线')}
                </div>`).join('');
            openDetailModal(
                `${actionLabel}结果：成功 ${succ} / 失败 ${fail}`,
                `<div style="max-height:50vh;overflow:auto;border:1px solid var(--bd);border-radius:8px;background:var(--card,#fff)">
                    ${okRows || '<div style="padding:8px 10px;color:var(--muted,#999)">无成功项</div>'}
                    <div style="padding:7px 10px;font-weight:700;color:var(--danger,#e53935);border-bottom:1px solid var(--bd)">失败明细</div>
                    ${rows || '<div style="padding:8px 10px;color:var(--muted,#999)">无失败项</div>'}
                </div>
                <div style="margin-top:14px;text-align:right">
                    <dfx-button onclick="closeDetailModal()" data-kind="default" data-label="关闭"></dfx-button>
                </div>`
            );
        } else {
            showToast(`${actionLabel}完成: 成功 ${succ} 条流水线已${actionLabel}`, 'success');
        }
        if (succ > 0 || fail > 0) {
            // 刷新场景列表以更新徽标
            if (typeof loadTestScenes === 'function') {
                await loadTestScenes();
            }
        }
    } catch (e) {
        console.error(`${actionLabel}场景流水线失败:`, e);
        showToast(`${actionLabel}失败: ${e.message}`, 'error');
    }
}

/**
 * 打开创建场景弹窗
 */
function openCreateSceneModal() {
    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    title.textContent = '创建测试场景';
    body.innerHTML = `
        <div class="detail-grid">
            <div class="detail-item full"><label>场景名称 *</label><input type="text" id="scene-name" placeholder="如：TL5稳定性专项" style="width:100%"></div>
            <div class="detail-item"><label>图标</label><input type="text" id="scene-icon" value="🎯" placeholder="emoji图标" style="width:100%"></div>
            <div class="detail-item"><label>排序</label><input type="number" id="scene-sort" value="0" style="width:100%"></div>
            <div class="detail-item full"><label>描述</label><textarea id="scene-desc" style="width:100%;height:60px" placeholder="场景描述..."></textarea></div>
        </div>
        <div style="margin-top:16px;text-align:right">
            <dfx-button onclick="closeDetailModal()" data-kind="default" data-label="取消"></dfx-button>
            <dfx-button onclick="createScene()" data-kind="primary" data-label="创建"></dfx-button>
        </div>
    `;
    modal.classList.add('show');
}

/**
 * 创建场景
 */
async function createScene() {
    const name = document.getElementById('scene-name').value.trim();
    const icon = document.getElementById('scene-icon').value.trim() || '🎯';
    const description = document.getElementById('scene-desc').value.trim();
    const sort = parseInt(document.getElementById('scene-sort').value) || 0;

    if (!name) {
        showToast('请输入场景名称', 'error');
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/api/test-scenes`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, icon, description, sort })
        });
        const result = await response.json();

        if (result.success) {
            showToast('场景创建成功', 'success');
            closeDetailModal();
            loadTestScenes();
        } else {
            showToast('创建失败: ' + (result.error || '未知错误'), 'error');
        }
    } catch (e) {
        showToast('创建失败: ' + e.message, 'error');
    }
}

/**
 * 打开编辑场景弹窗
 */
async function openEditSceneModal(sceneId) {
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) return;

    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    title.textContent = '编辑测试场景';
    body.innerHTML = `
        <div class="detail-grid">
            <div class="detail-item full"><label>场景名称 *</label><input type="text" id="scene-name" value="${escapeHtml(scene.name)}" style="width:100%"></div>
            <div class="detail-item"><label>图标</label><input type="text" id="scene-icon" value="${scene.icon || '🎯'}" style="width:100%"></div>
            <div class="detail-item"><label>排序</label><input type="number" id="scene-sort" value="${scene.sort || 0}" style="width:100%"></div>
            <div class="detail-item full"><label>描述</label><textarea id="scene-desc" style="width:100%;height:60px">${scene.description || ''}</textarea></div>
        </div>
        <div style="margin-top:16px;text-align:right">
            <dfx-button onclick="closeDetailModal()" data-kind="default" data-label="取消"></dfx-button>
            <button class="btn btn-primary" onclick="updateScene(${sceneId})">保存</button>
        </div>
    `;
    modal.classList.add('show');
}

/**
 * 更新场景
 */
async function updateScene(sceneId) {
    const name = document.getElementById('scene-name').value.trim();
    const icon = document.getElementById('scene-icon').value.trim() || '🎯';
    const description = document.getElementById('scene-desc').value.trim();
    const sort = parseInt(document.getElementById('scene-sort').value) || 0;

    if (!name) {
        showToast('请输入场景名称', 'error');
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/api/test-scenes/${sceneId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, icon, description, sort })
        });
        const result = await response.json();

        if (result.success) {
            showToast('场景更新成功', 'success');
            closeDetailModal();
            loadTestScenes();
        } else {
            showToast('更新失败: ' + (result.error || '未知错误'), 'error');
        }
    } catch (e) {
        showToast('更新失败: ' + e.message, 'error');
    }
}

/**
 * 删除场景
 */
async function deleteScene(sceneId) {
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) return;

    if (!confirm(`确定删除场景 "${scene.name}"？\n该场景下的流水线关联也会被移除。`)) return;

    try {
        const response = await fetch(`${API_BASE}/api/test-scenes/${sceneId}`, { method: 'DELETE' });
        const result = await response.json();

        if (result.success) {
            showToast('场景已删除', 'success');
            loadTestScenes();
        } else {
            showToast('删除失败: ' + (result.error || '未知错误'), 'error');
        }
    } catch (e) {
        showToast('删除失败: ' + e.message, 'error');
    }
}


// ============================================================
// 管理流水线弹窗（列表视图 + 添加视图切换）
// ============================================================

// 撤销删除的暂存：sceneId -> [{pipeline_id, pipeline_name, timer}]
const _scenePipelineRemoveUndoMap = new Map();

/**
 * 打开管理流水线弹窗（默认列表视图）
 */
async function openManagePipelinesModal(sceneId) {
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) return;

    const modal = document.getElementById('detail-modal');
    const title = document.getElementById('detail-modal-title');
    const body = document.getElementById('detail-modal-body');

    title.innerHTML = `📋 管理流水线 · ${escapeHtml(scene.name)} <span id="manage-pipelines-count-badge" style="font-size:13px;color:var(--t2);font-weight:500;margin-left:6px">(${(scene.pipelines || []).length})</span>`;
    body.innerHTML = `
        <div id="manage-pipelines-view">
            <div style="text-align:center;padding:20px;color:var(--t2);font-size:13px">加载中...</div>
        </div>
    `;
    modal.classList.add('show');

    await renderManagePipelinesListView(sceneId);
}

/**
 * 渲染列表视图：已关联的流水线
 */
async function renderManagePipelinesListView(sceneId) {
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) return;

    const viewEl = document.getElementById('manage-pipelines-view');
    if (!viewEl) return;

    // 重新拉一次最新场景数据，避免本地缓存不一致
    let pipelines = scene.pipelines || [];
    try {
        const resp = await fetch(`${API_BASE}/api/test-scenes/${sceneId}`);
        if (resp.ok) {
            const result = await resp.json();
            if (result.data?.pipelines) {
                pipelines = result.data.pipelines;
                scene.pipelines = pipelines;
            }
        }
    } catch (e) { /* 用现有缓存 */ }

    const badge = document.getElementById('manage-pipelines-count-badge');
    if (badge) badge.textContent = `(${pipelines.length})`;

    if (pipelines.length === 0) {
        viewEl.innerHTML = `
            <div style="text-align:center;padding:30px 20px;color:var(--t2)">
                <div style="font-size:36px;opacity:0.4;margin-bottom:8px">📋</div>
                <div style="font-size:13px">该场景还没有关联流水线</div>
            </div>
            <div style="margin-top:16px;text-align:right;border-top:1px solid var(--bd);padding-top:12px">
                <button class="btn btn-primary" onclick="switchManagePipelinesToAdd(${sceneId})">+ 添加流水线</button>
            </div>
        `;
        return;
    }

    const rowsHtml = pipelines.map(p => {
        const issueBadge = (p.issue_count && p.issue_count > 0)
            ? `<span style="margin-left:6px;padding:1px 6px;background:rgba(239,68,68,0.1);color:var(--r);border-radius:8px;font-size:10px;font-weight:600">${p.issue_count} 问题</span>`
            : '';
        return `
            <div style="display:flex;align-items:center;gap:8px;padding:9px 10px;border:1px solid var(--bd);border-radius:8px;margin-bottom:6px;background:var(--bg2);transition:border-color 0.15s" onmouseover="this.style.borderColor='var(--c)'" onmouseout="this.style.borderColor='var(--bd)'">
                <span style="flex:1;min-width:0;cursor:pointer;color:var(--t);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="在新标签页打开详情" onclick="openPipelineDetailInNewTab('${escapeHtml(p.pipeline_id)}')">${escapeHtml(p.name || p.pipeline_id)}${issueBadge}</span>
                <button class="action-btn danger" style="flex-shrink:0;padding:4px 8px" title="从场景移除" onclick="removePipelineFromScene(${sceneId}, '${escapeHtml(p.pipeline_id)}', '${escapeHtml((p.name || '').replace(/'/g, "\\'"))}')" aria-label="从场景移除"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
        `;
    }).join('');

    viewEl.innerHTML = `
        <div style="margin-bottom:8px;font-size:11px;color:var(--t2);letter-spacing:0.04em">已关联流水线（${pipelines.length}）</div>
        <div style="max-height:380px;overflow-y:auto;padding-right:2px">
            ${rowsHtml}
        </div>
        <div style="margin-top:6px;font-size:11px;color:var(--t2);text-align:center">点名称在新窗口打开详情 · 点 ✕ 移除</div>
        <div style="margin-top:14px;text-align:right;border-top:1px solid var(--bd);padding-top:12px">
            <button class="btn btn-primary" onclick="switchManagePipelinesToAdd(${sceneId})">+ 添加流水线</button>
        </div>
    `;
}

/**
 * 切换到添加视图
 */
let _addPipelineStaging = new Set(); // 暂存的 pipeline_id

async function switchManagePipelinesToAdd(sceneId) {
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) return;

    const viewEl = document.getElementById('manage-pipelines-view');
    if (!viewEl) return;

    viewEl.innerHTML = `<div style="text-align:center;padding:20px;color:var(--t2);font-size:13px">加载流水线列表...</div>`;

    let pipelineOptions = [];
    try {
        const result = await api.getPipelines({ page: 1, limit: 1000 });
        pipelineOptions = result.data || [];
    } catch (e) {
        viewEl.innerHTML = `<div style="color:var(--r);padding:20px;text-align:center">获取流水线列表失败: ${escapeHtml(e.message)}</div>`;
        return;
    }

    const existingIds = new Set((scene.pipelines || []).map(p => p.pipeline_id));
    _addPipelineStaging = new Set();

    const groupedPipelines = {};
    for (const p of pipelineOptions) {
        const version = p.version || '未分类版本';
        const type = getTypeName(p.suite_type) || '未分类类型';
        if (!groupedPipelines[version]) groupedPipelines[version] = {};
        if (!groupedPipelines[version][type]) groupedPipelines[version][type] = [];
        groupedPipelines[version][type].push(p);
    }

    const title = document.getElementById('detail-modal-title');
    title.innerHTML = `+ 添加流水线 · ${escapeHtml(scene.name)} <span style="font-size:12px;color:var(--t2);margin-left:6px;cursor:pointer;text-decoration:underline" onclick="renderManagePipelinesListView(${sceneId})">← 返回列表</span>`;

    viewEl.innerHTML = `
        <div style="margin-bottom:10px">
            <input type="text" id="pipeline-search" placeholder="搜索流水线名称...(回车或停顿3秒后过滤)" style="width:100%;padding:10px 14px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:14px" oninput="debouncedFilterPipelineTree()" onkeydown="onPipelineSearchKeydown(event)">
        </div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;padding:8px 12px;background:var(--surface-2);border-radius:6px;font-size:12px">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                <input type="checkbox" id="select-all-pipelines" onchange="toggleSelectAllPipelinesStaging()">
                <span style="font-weight:500">全选</span>
            </label>
            <span style="color:var(--t2)">共 ${pipelineOptions.length} 个，本次添加 <span id="selected-pipeline-count" style="color:var(--c);font-weight:700">0</span></span>
        </div>
        <div id="pipeline-tree-container" style="max-height:340px;overflow-y:auto;border:1px solid var(--bd);border-radius:8px;padding:8px" onchange="handlePipelineTreeChangeStaging(event)">
            ${renderPipelineTreeForStaging(groupedPipelines, existingIds)}
        </div>
        <div style="margin-top:14px;text-align:right;border-top:1px solid var(--bd);padding-top:12px">
            <button class="btn btn-secondary" onclick="renderManagePipelinesListView(${sceneId})">← 返回列表</button>
            <button class="btn btn-primary" id="add-pipelines-submit-btn" onclick="submitAddPipelinesStaging(${sceneId})">添加（0）</button>
        </div>
    `;
}

/**
 * 渲染树（添加视图专用，不勾选已有，已有项禁用并标记）
 */
function renderPipelineTreeForStaging(groupedPipelines, existingIds) {
    const versions = Object.keys(groupedPipelines).sort();
    if (versions.length === 0) {
        return '<div style="color:var(--t2);text-align:center;padding:20px">无可用流水线</div>';
    }

    let html = '';
    for (const version of versions) {
        const types = Object.keys(groupedPipelines[version]).sort();
        let availableInVersion = 0;
        for (const type of types) {
            availableInVersion += groupedPipelines[version][type].filter(p => !existingIds.has(p.pipeline_id)).length;
        }

        html += `
            <div class="pipeline-version-group" data-version="${escapeHtml(version)}">
                <div class="pipeline-version-header" style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:#1f2937;color:#fff;border-radius:6px;margin-bottom:6px;cursor:pointer" onclick="toggleVersionGroup(this)">
                    <span class="expand-icon" style="transition:transform 0.2s;font-size:10px;color:#fff">▼</span>
                    <input type="checkbox" class="version-checkbox" onchange="toggleVersionSelectionStaging(this)" onclick="event.stopPropagation()">
                    <span style="font-weight:600;font-size:14px;color:#fff">${escapeHtml(version)}</span>
                    <span style="color:rgba(255,255,255,0.7);font-size:12px">(可加 ${availableInVersion}/${types.reduce((s, t) => s + groupedPipelines[version][t].length, 0)})</span>
                </div>
                <div class="pipeline-version-children" style="margin-left:32px">
                    ${types.map(type => {
                        const availableInType = groupedPipelines[version][type].filter(p => !existingIds.has(p.pipeline_id)).length;
                        return `
                        <div class="pipeline-type-group" data-type="${escapeHtml(type)}">
                            <div class="pipeline-type-header" style="display:flex;align-items:center;gap:8px;padding:6px 8px;cursor:pointer;margin-left:-8px" onclick="toggleTypeGroup(this)">
                                <span class="expand-icon" style="font-size:10px;width:16px;text-align:center">▼</span>
                                <input type="checkbox" class="type-checkbox" onchange="toggleTypeSelectionStaging(this)" onclick="event.stopPropagation()">
                                <span style="font-weight:500;font-size:13px">${escapeHtml(type)}</span>
                                <span style="color:var(--t2);font-size:11px">(可加 ${availableInType}/${groupedPipelines[version][type].length})</span>
                            </div>
                            <div class="pipeline-type-children" style="margin-left:24px">
                                ${groupedPipelines[version][type].map(p => {
                                    const isExisting = existingIds.has(p.pipeline_id);
                                    return `
                                    <label style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;cursor:${isExisting ? 'not-allowed' : 'pointer'};opacity:${isExisting ? 0.45 : 1};background:${isExisting ? 'rgba(0,212,255,0.05)' : 'transparent'};border-radius:4px" title="${isExisting ? '已关联，不可重复添加' : ''}">
                                        <input type="checkbox" class="pipeline-checkbox" data-pipeline-id="${p.pipeline_id}" ${isExisting ? 'disabled' : ''} ${isExisting ? 'checked' : ''}>
                                        <span style="font-size:13px">${escapeHtml(p.name)}</span>
                                        ${isExisting ? '<span style="font-size:10px;color:var(--c);padding:1px 5px;background:rgba(0,212,255,0.1);border-radius:4px">已关联</span>' : ''}
                                    </label>
                                    `;
                                }).join('')}
                            </div>
                        </div>
                        `;
                    }).join('')}
                </div>
            </div>
        `;
    }
    return html;
}

/**
 * 流水线树复选框变更处理（暂存模式）
 */
function handlePipelineTreeChangeStaging(event) {
    const target = event.target;
    if (!target.classList.contains('pipeline-checkbox') || target.disabled) return;

    const label = target.closest('label');
    if (label) {
        label.style.background = target.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
        label.style.borderRadius = target.checked ? '4px' : '0';
    }

    if (target.checked) {
        _addPipelineStaging.add(target.dataset.pipelineId);
    } else {
        _addPipelineStaging.delete(target.dataset.pipelineId);
    }

    updateAddStagingCount();

    const typeGroup = target.closest('.pipeline-type-group');
    const versionGroup = target.closest('.pipeline-version-group');
    if (typeGroup) updateTypeCheckboxStaging(typeGroup);
    if (versionGroup) updateVersionCheckboxStaging(versionGroup);
}

function toggleVersionSelectionStaging(checkbox) {
    const group = checkbox.closest('.pipeline-version-group');
    group.querySelectorAll('label input[type="checkbox"]:not(:disabled)').forEach(cb => {
        cb.checked = checkbox.checked;
        if (checkbox.checked) _addPipelineStaging.add(cb.dataset.pipelineId);
        else _addPipelineStaging.delete(cb.dataset.pipelineId);
        const label = cb.closest('label');
        if (label) {
            label.style.background = cb.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
            label.style.borderRadius = cb.checked ? '4px' : '0';
        }
    });
    group.querySelectorAll('.pipeline-type-group').forEach(tg => updateTypeCheckboxStaging(tg));
    updateAddStagingCount();
}

function toggleTypeSelectionStaging(checkbox) {
    const group = checkbox.closest('.pipeline-type-group');
    group.querySelectorAll('label input[type="checkbox"]:not(:disabled)').forEach(cb => {
        cb.checked = checkbox.checked;
        if (checkbox.checked) _addPipelineStaging.add(cb.dataset.pipelineId);
        else _addPipelineStaging.delete(cb.dataset.pipelineId);
        const label = cb.closest('label');
        if (label) {
            label.style.background = cb.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
            label.style.borderRadius = cb.checked ? '4px' : '0';
        }
    });
    updateVersionCheckboxStaging(checkbox.closest('.pipeline-version-group'));
    updateAddStagingCount();
}

function toggleSelectAllPipelinesStaging() {
    const selectAll = document.getElementById('select-all-pipelines');
    const checked = selectAll.checked;
    document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox:not(:disabled)').forEach(cb => {
        cb.checked = checked;
        if (checked) _addPipelineStaging.add(cb.dataset.pipelineId);
        else _addPipelineStaging.delete(cb.dataset.pipelineId);
        const label = cb.closest('label');
        if (label) {
            label.style.background = cb.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
            label.style.borderRadius = cb.checked ? '4px' : '0';
        }
    });
    document.querySelectorAll('.version-checkbox, .type-checkbox').forEach(cb => cb.checked = checked);
    document.querySelectorAll('.pipeline-version-group').forEach(g => updateVersionCheckboxStaging(g));
    updateAddStagingCount();
}

function updateVersionCheckboxStaging(group) {
    const items = group.querySelectorAll('label input[type="checkbox"]:not(:disabled)');
    const checkedItems = group.querySelectorAll('label input[type="checkbox"]:not(:disabled):checked');
    const versionCheckbox = group.querySelector('.version-checkbox');
    if (versionCheckbox) {
        versionCheckbox.checked = items.length > 0 && checkedItems.length === items.length;
        versionCheckbox.indeterminate = checkedItems.length > 0 && checkedItems.length < items.length;
    }
}

function updateTypeCheckboxStaging(group) {
    const items = group.querySelectorAll('label input[type="checkbox"]:not(:disabled)');
    const checkedItems = group.querySelectorAll('label input[type="checkbox"]:not(:disabled):checked');
    const typeCheckbox = group.querySelector('.type-checkbox');
    if (typeCheckbox) {
        typeCheckbox.checked = items.length > 0 && checkedItems.length === items.length;
        typeCheckbox.indeterminate = checkedItems.length > 0 && checkedItems.length < items.length;
    }
}

function updateAddStagingCount() {
    const count = _addPipelineStaging.size;
    const countEl = document.getElementById('selected-pipeline-count');
    if (countEl) countEl.textContent = count;
    const submitBtn = document.getElementById('add-pipelines-submit-btn');
    if (submitBtn) {
        submitBtn.textContent = `添加（${count}）`;
        submitBtn.disabled = count === 0;
        submitBtn.style.opacity = count === 0 ? 0.5 : 1;
    }
    const selectAll = document.getElementById('select-all-pipelines');
    if (selectAll) {
        const total = document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox:not(:disabled)').length;
        selectAll.checked = total > 0 && count === total;
        selectAll.indeterminate = count > 0 && count < total;
    }
}

/**
 * 提交添加暂存的流水线
 */
async function submitAddPipelinesStaging(sceneId) {
    const pipelineIds = Array.from(_addPipelineStaging);
    if (pipelineIds.length === 0) {
        showToast('请先勾选要添加的流水线', 'error');
        return;
    }

    const btn = document.getElementById('add-pipelines-submit-btn');
    if (btn) { btn.disabled = true; btn.textContent = '提交中...'; }

    try {
        const response = await fetch(`${API_BASE}/api/test-scenes/${sceneId}/pipelines`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pipeline_ids: pipelineIds })
        });
        const result = await response.json();

        if (result.success) {
            showToast(`已添加 ${pipelineIds.length} 条流水线`, 'success');
            _addPipelineStaging = new Set();
            // 失效摘要缓存（让卡片下次刷新拿到新数据）
            if (sceneTimedTasksSummaryData) sceneTimedTasksSummaryData = null;
            await loadTestScenes();
            await renderManagePipelinesListView(sceneId);
        } else {
            showToast('添加失败: ' + (result.error || '未知错误'), 'error');
            if (btn) { btn.disabled = false; btn.textContent = `添加（${pipelineIds.length}）`; }
        }
    } catch (e) {
        showToast('添加失败: ' + e.message, 'error');
        if (btn) { btn.disabled = false; btn.textContent = `添加（${pipelineIds.length}）`; }
    }
}

/**
 * 从场景移除流水线（立即删除 + 3 秒撤销 toast）
 */
async function removePipelineFromScene(sceneId, pipelineId, pipelineName) {
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) return;

    // 立即从 UI 移除
    const originalPipelines = scene.pipelines ? scene.pipelines.slice() : [];
    scene.pipelines = (scene.pipelines || []).filter(p => p.pipeline_id !== pipelineId);
    await renderManagePipelinesListView(sceneId);

    // 3 秒撤销 toast
    const undoKey = `${sceneId}:${pipelineId}`;
    const timerId = setTimeout(async () => {
        _scenePipelineRemoveUndoMap.delete(undoKey);
        try {
            const resp = await fetch(`${API_BASE}/api/test-scenes/${sceneId}/pipelines/${encodeURIComponent(pipelineId)}`, { method: 'DELETE' });
            const result = await resp.json();
            if (!result.success) {
                showToast(`移除 ${pipelineName} 失败: ${result.error || ''}`, 'error');
                // 失败时回滚 UI
                scene.pipelines = originalPipelines;
                await renderManagePipelinesListView(sceneId);
            } else {
                // 失效摘要缓存
                if (sceneTimedTasksSummaryData) sceneTimedTasksSummaryData = null;
                loadTestScenes();
            }
        } catch (e) {
            showToast(`移除失败: ${e.message}`, 'error');
            scene.pipelines = originalPipelines;
            await renderManagePipelinesListView(sceneId);
        }
    }, 3000);

    _scenePipelineRemoveUndoMap.set(undoKey, { timerId, sceneId, pipelineId, pipelineName, originalPipelines });

    showToast(`已移除 ${pipelineName}（3 秒内可撤销）`, 'info', {
        action: { label: '撤销', callback: () => undoRemovePipeline(sceneId, pipelineId) }
    });
}

/**
 * 撤销移除
 */
function undoRemovePipeline(sceneId, pipelineId) {
    const undoKey = `${sceneId}:${pipelineId}`;
    const undo = _scenePipelineRemoveUndoMap.get(undoKey);
    if (!undo) {
        showToast('撤销窗口已过期', 'error');
        return;
    }
    clearTimeout(undo.timerId);
    _scenePipelineRemoveUndoMap.delete(undoKey);

    const scene = testScenesData.find(s => s.id === sceneId);
    if (scene) {
        scene.pipelines = undo.originalPipelines;
        renderManagePipelinesListView(sceneId);
    }
    showToast(`已撤销移除 ${undo.pipelineName}`, 'success');
}

/**
 * 在新标签页打开流水线详情
 */
function openPipelineDetailInNewTab(pipelineId) {
    const url = location.pathname + (location.search || '') + '#pipeline-detail?pipeline_id=' + encodeURIComponent(pipelineId);
    window.open(url, '_blank');
}

/**
 * 初始化已选流水线的样式和复选框状态
 */
function initSelectedPipelines() {
    document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox:checked').forEach(cb => {
        const label = cb.closest('label');
        if (label) {
            label.style.background = 'rgba(0,212,255,0.1)';
            label.style.borderRadius = '4px';
        }
    });
    updateAllParentCheckboxes();
}

/**
 * 更新所有父级复选框状态
 */
function updateAllParentCheckboxes() {
    document.querySelectorAll('.pipeline-type-group').forEach(group => {
        updateTypeCheckbox(group);
    });
    document.querySelectorAll('.pipeline-version-group').forEach(group => {
        updateVersionCheckbox(group);
    });
}

/**
 * 渲染流水线树状结构
 */
function renderPipelineTree(groupedPipelines) {
    const versions = Object.keys(groupedPipelines).sort();
    if (versions.length === 0) {
        return '<div style="color:var(--t2);text-align:center;padding:20px">所有流水线已添加或暂无可用流水线</div>';
    }

    let html = '';
    for (const version of versions) {
        const types = Object.keys(groupedPipelines[version]).sort();
        const versionCount = types.reduce((sum, t) => sum + groupedPipelines[version][t].length, 0);

        html += `
            <div class="pipeline-version-group" data-version="${escapeHtml(version)}">
                <div class="pipeline-version-header" style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:#1f2937;border-radius:6px;margin-bottom:6px;cursor:pointer" onclick="toggleVersionGroup(this)">
                    <span class="expand-icon" style="transition:transform 0.2s;font-size:10px">▼</span>
                    <input type="checkbox" class="version-checkbox" onchange="toggleVersionSelection(this, '${escapeHtml(version)}')" onclick="event.stopPropagation()">
                    <span style="font-weight:600;font-size:14px">${escapeHtml(version)}</span>
                    <span style="color:var(--t2);font-size:12px">(${versionCount})</span>
                </div>
                <div class="pipeline-version-children" style="margin-left:32px">
                    ${types.map(type => `
                        <div class="pipeline-type-group" data-type="${escapeHtml(type)}">
                            <div class="pipeline-type-header" style="display:flex;align-items:center;gap:8px;padding:6px 8px;cursor:pointer;margin-left:-8px" onclick="toggleTypeGroup(this)">
                                <span class="expand-icon" style="font-size:10px;width:16px;text-align:center">▼</span>
                                <input type="checkbox" class="type-checkbox" onchange="toggleTypeSelection(this, '${escapeHtml(version)}', '${escapeHtml(type)}')" onclick="event.stopPropagation()">
                                <span style="font-weight:500;font-size:13px">${escapeHtml(type)}</span>
                                <span style="color:var(--t2);font-size:11px">(${groupedPipelines[version][type].length})</span>
                            </div>
                            <div class="pipeline-type-children" style="margin-left:24px">
                                ${groupedPipelines[version][type].map(p => `
                                    <label style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;cursor:pointer">
                                        <input type="checkbox" class="pipeline-checkbox" data-pipeline-id="${p.pipeline_id}" ${p.isSelected ? 'checked' : ''}>
                                        <span style="font-size:13px">${escapeHtml(p.name)}</span>
                                    </label>
                                `).join('')}
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    }
    return html;
}

/**
 * 切换版本组展开/折叠
 */
function toggleVersionGroup(header) {
    const children = header.nextElementSibling;
    const icon = header.querySelector('.expand-icon');
    if (children.style.display === 'none') {
        children.style.display = '';
        icon.textContent = '▼';
    } else {
        children.style.display = 'none';
        icon.textContent = '▶';
    }
}

/**
 * 切换类型组展开/折叠
 */
function toggleTypeGroup(header) {
    const children = header.nextElementSibling;
    const icon = header.querySelector('.expand-icon');
    if (children.style.display === 'none') {
        children.style.display = '';
        icon.textContent = '▼';
    } else {
        children.style.display = 'none';
        icon.textContent = '▶';
    }
}

/**
 * 流水线树复选框变更处理（事件委托）
 */
function handlePipelineTreeChange(event) {
    const target = event.target;
    if (!target.classList.contains('pipeline-checkbox')) return;

    const label = target.closest('label');
    if (label) {
        label.style.background = target.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
        label.style.borderRadius = target.checked ? '4px' : '0';
    }

    // 更新计数
    const countEl = document.getElementById('selected-pipeline-count');
    const selectAllEl = document.getElementById('select-all-pipelines');
    if (countEl) {
        const count = document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox:checked').length;
        countEl.textContent = count;
    }
    if (selectAllEl) {
        const total = document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox').length;
        const checked = document.querySelectorAll('#pipeline-tree-container .pipeline-checkbox:checked').length;
        selectAllEl.checked = total > 0 && checked === total;
        selectAllEl.indeterminate = checked > 0 && checked < total;
    }

    // 更新父级复选框状态
    const typeGroup = target.closest('.pipeline-type-group');
    const versionGroup = target.closest('.pipeline-version-group');
    if (typeGroup) updateTypeCheckbox(typeGroup);
    if (versionGroup) updateVersionCheckbox(versionGroup);
}

/**
 * 流水线复选框变更处理
 */
function onPipelineCheckboxChange(checkbox) {
    const item = checkbox.closest('label');
    item.style.background = checkbox.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
    item.style.borderRadius = checkbox.checked ? '4px' : '0';
    updateSelectedCount();
    const versionGroup = item.closest('.pipeline-version-group');
    const typeGroup = item.closest('.pipeline-type-group');
    if (versionGroup) updateVersionCheckbox(versionGroup);
    if (typeGroup) updateTypeCheckbox(typeGroup);
}


/**
 * 切换版本选择（选中/取消该版本下所有流水线）
 */
function toggleVersionSelection(checkbox, version) {
    const group = checkbox.closest('.pipeline-version-group');
    const items = group.querySelectorAll('label');
    items.forEach(item => {
        const cb = item.querySelector('input[type="checkbox"]');
        cb.checked = checkbox.checked;
        item.style.background = checkbox.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
        item.style.borderRadius = checkbox.checked ? '4px' : '0';
    });
    // 更新类型复选框状态
    group.querySelectorAll('.pipeline-type-group').forEach(typeGroup => {
        updateTypeCheckbox(typeGroup);
    });
    updateSelectedCount();
}

/**
 * 切换类型选择
 */
function toggleTypeSelection(checkbox, version, type) {
    const group = checkbox.closest('.pipeline-type-group');
    const items = group.querySelectorAll('label');
    items.forEach(item => {
        const cb = item.querySelector('input[type="checkbox"]');
        cb.checked = checkbox.checked;
        item.style.background = checkbox.checked ? 'rgba(0,212,255,0.1)' : 'transparent';
        item.style.borderRadius = checkbox.checked ? '4px' : '0';
    });
    updateSelectedCount();
    updateVersionCheckbox(checkbox.closest('.pipeline-version-group'));
}

/**
 * 全选/取消全选
 */
function toggleSelectAllPipelines() {
    const selectAll = document.getElementById('select-all-pipelines');
    const checked = selectAll.checked;
    document.querySelectorAll('.pipeline-checkbox').forEach(cb => cb.checked = checked);
    document.querySelectorAll('#pipeline-tree-container label').forEach(item => {
        item.style.background = checked ? 'rgba(0,212,255,0.1)' : 'transparent';
        item.style.borderRadius = checked ? '4px' : '0';
    });
    document.querySelectorAll('.version-checkbox, .type-checkbox').forEach(cb => cb.checked = checked);
    updateSelectedCount();

    // 更新所有版本和类型的复选框状态
    document.querySelectorAll('.pipeline-version-group').forEach(group => {
        updateVersionCheckbox(group);
    });
}

/**
 * 更新版本复选框状态
 */
function updateVersionCheckbox(group) {
    const items = group.querySelectorAll('label');
    const checkedItems = group.querySelectorAll('label input[type="checkbox"]:checked');
    const versionCheckbox = group.querySelector('.version-checkbox');
    if (versionCheckbox) {
        versionCheckbox.checked = items.length > 0 && checkedItems.length === items.length;
        versionCheckbox.indeterminate = checkedItems.length > 0 && checkedItems.length < items.length;
    }
}

/**
 * 更新类型复选框状态
 */
function updateTypeCheckbox(group) {
    const items = group.querySelectorAll('label');
    const checkedItems = group.querySelectorAll('label input[type="checkbox"]:checked');
    const typeCheckbox = group.querySelector('.type-checkbox');
    if (typeCheckbox) {
        typeCheckbox.checked = items.length > 0 && checkedItems.length === items.length;
        typeCheckbox.indeterminate = checkedItems.length > 0 && checkedItems.length < items.length;
    }
}

/**
 * 过滤流水线树
 */
function filterPipelineTree() {
    const keyword = document.getElementById('pipeline-search').value.toLowerCase().trim();

    // 过滤流水线项
    document.querySelectorAll('#pipeline-tree-container label').forEach(item => {
        const name = item.querySelector('span').textContent.toLowerCase();
        const visible = !keyword || name.includes(keyword);
        item.style.display = visible ? 'flex' : 'none';
    });

    // 过滤空类型组
    document.querySelectorAll('.pipeline-type-group').forEach(group => {
        const visibleLabels = group.querySelectorAll('label:not([style*="none"])');
        const hasVisible = Array.from(visibleLabels).some(item => item.style.display !== 'none');
        group.style.display = hasVisible ? '' : 'none';
    });

    // 过滤空版本组
    document.querySelectorAll('.pipeline-version-group').forEach(group => {
        const visibleTypes = group.querySelectorAll('.pipeline-type-group:not([style*="none"])');
        group.style.display = visibleTypes.length > 0 ? '' : 'none';
    });
}

// 防抖计时器：输入停顿3秒后触发过滤，避免中文输入法 composing 期间被打断
let _pipelineSearchDebounceTimer = null;
function debouncedFilterPipelineTree() {
    if (_pipelineSearchDebounceTimer) clearTimeout(_pipelineSearchDebounceTimer);
    _pipelineSearchDebounceTimer = setTimeout(() => {
        _pipelineSearchDebounceTimer = null;
        filterPipelineTree();
    }, 3000);
}

// 回车立即触发过滤，并阻止 composing 期间回车被吞
function onPipelineSearchKeydown(event) {
    if (event.key === 'Enter') {
        event.preventDefault();
        if (_pipelineSearchDebounceTimer) {
            clearTimeout(_pipelineSearchDebounceTimer);
            _pipelineSearchDebounceTimer = null;
        }
        filterPipelineTree();
    }
}

/**
 * 保存场景的所有流水线（替换）
 */
async function saveScenePipelines(sceneId) {
    const selectedItems = document.querySelectorAll('#pipeline-tree-container label input[type="checkbox"]:checked');
    const pipelineIds = Array.from(selectedItems).map(cb => cb.dataset.pipelineId);

    try {
        const response = await fetch(`${API_BASE}/api/test-scenes/${sceneId}/pipelines`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pipeline_ids: pipelineIds })
        });
        const result = await response.json();

        if (result.success) {
            showToast(`保存成功，共 ${pipelineIds.length} 条流水线`, 'success');
            closeDetailModal();
            loadTestScenes();
        } else {
            showToast('保存失败: ' + (result.error || '未知错误'), 'error');
        }
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
    }
}


// ============================================================
// 批量编辑功能
// ============================================================

/**
 * 切换批量编辑模式
 */
function toggleBatchMode(e) {
    if (e) e.stopPropagation();
    if (!batchMode) {
        enterBatchMode();
    } else {
        exitBatchMode();
    }
}

function enterBatchMode() {
    batchMode = true;
    batchSelectedIds = [];
    // 重新渲染 SmartTable，filterBarHtml 会切换为批量编辑按钮
    if (suiteSmartTable) {
        suiteSmartTable.filterBarHtml = buildSuiteFilterBarHtml();
        suiteSmartTable.render();
    }
}

function exitBatchMode() {
    batchMode = false;
    batchSelectedIds = [];
    // 恢复 SmartTable 的普通 filterBar
    if (suiteSmartTable) {
        suiteSmartTable.filterBarHtml = buildSuiteFilterBarHtml();
        suiteSmartTable.render();
    }
}


/**
 * 更新已选数量
 */
function updateBatchSelectedCount() {
    const checkboxes = document.querySelectorAll('.batch-row-cb:checked');
    batchSelectedIds = Array.from(checkboxes).map(cb => parseInt(cb.value));
    const countEl = document.getElementById('batch-selected-count');
    if (countEl) countEl.textContent = `已选 ${batchSelectedIds.length}`;
}

/**
 * 打开批量编辑弹窗
 */
function openBatchEditModal() {
    if (batchSelectedIds.length === 0) {
        showToast('请先选择至少一条流水线', 'error');
        return;
    }

    const body = document.getElementById('batch-edit-modal-body');
    body.innerHTML = `
        <div style="margin-bottom:12px;color:var(--t2);font-size:13px">已选择 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线</div>
        <div style="display:flex;flex-direction:column;gap:8px">
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchTesterEditModal()">
                <span>👤</span><span style="margin-left:6px">修改测试人员</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchBranchModal('ecloud')">
                <span>🌿</span><span style="margin-left:6px">修改ecloud分支</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchBranchModal('epoch')">
                <span>🔖</span><span style="margin-left:6px">修改epoch分支</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchCatalogModal()">
                <span>📁</span><span style="margin-left:6px">修改用例目录</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchTimedTasksModal()">
                <span>⏰</span><span style="margin-left:6px">修改定时任务</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchDeleteEnvTimedTasksModal()">
                <span>🗑️</span><span style="margin-left:6px">删除环境定时任务</span>
                <span style="margin-left:auto;color:var(--t2);font-size:11px">按环境IP批量删除</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchMoveModal()">
                <span>🔀</span><span style="margin-left:6px">移动流水线路径</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchActiveModal()">
                <span>✅</span><span style="margin-left:6px">批量启用/禁用</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchConcurrencyModal()">
                <span>⚙️</span><span style="margin-left:6px">批量修改并发数</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchOvertimeModal()">
                <span>⏱️</span><span style="margin-left:6px">超时自动禁用</span>
            </button>
            <button class="btn btn-secondary" style="text-align:left;justify-content:flex-start" onclick="openBatchExecutorLabelModal()">
                <span>🖥️</span><span style="margin-left:6px">修改执行机标签</span>
                <span style="margin-left:auto;color:var(--t2);font-size:11px">所有执行步骤</span>
            </button>
        </div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = '批量编辑';
    const modal = document.querySelector('#batch-edit-modal .modal-content');
    if (modal) modal.style.maxWidth = '520px';
    document.getElementById('batch-edit-modal-footer').innerHTML = '';
    document.getElementById('batch-edit-modal').classList.add('show');
}

/**
 * 打开批量启用/禁用弹窗
 */
function openBatchActiveModal() {
    document.getElementById('batch-edit-modal-body').innerHTML = `
        <div style="margin-bottom:12px;color:var(--t2);font-size:13px">已选择 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线</div>
        <div style="display:flex;flex-direction:column;gap:10px">
            <label style="display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--bd);border-radius:8px;cursor:pointer">
                <input type="radio" name="batch-active-value" value="enable" checked style="cursor:pointer">
                <span style="color:var(--g);font-weight:600">✅ 启用</span>
                <span style="color:var(--t2);font-size:12px;margin-left:4px">流水线会被定时任务触发</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--bd);border-radius:8px;cursor:pointer">
                <input type="radio" name="batch-active-value" value="disable" style="cursor:pointer">
                <span style="color:var(--r);font-weight:600">⛔ 禁用</span>
                <span style="color:var(--t2);font-size:12px;margin-left:4px">流水线不再被触发（配置保留）</span>
            </label>
        </div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = '批量启用/禁用流水线';
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchActive()">提交</button>
    `;
}

/**
 * 提交批量启用/禁用
 */
async function submitBatchActive() {
    const value = document.querySelector('input[name="batch-active-value"]:checked')?.value;
    if (!value) {
        showToast('请选择启用或禁用', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: 'update_active',
            values: value
        });
        if (result.error) {
            showToast('批量' + (value === 'enable' ? '启用' : '禁用') + '失败: ' + result.error, 'error');
        } else {
            const succ = result.success?.length || 0;
            const fail = result.failed?.length || 0;
            showToast(`成功 ${succ} 条，失败 ${fail} 条`, fail > 0 ? 'warn' : 'success');
            if (succ > 0) {
                closeBatchEditModal();
                exitBatchMode();
                loadTestSuiteSuiteData(1, true);
            }
        }
    } catch (e) {
        showToast('批量' + (value === 'enable' ? '启用' : '禁用') + '失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

/**
 * 打开批量修改并发数弹窗
 */
function openBatchConcurrencyModal() {
    document.getElementById('batch-edit-modal-body').innerHTML = `
        <div style="margin-bottom:12px;color:var(--t2);font-size:13px">已选择 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线</div>
        <div style="margin-bottom:8px;color:var(--t);font-size:13px">并发数（1~50，默认 1）</div>
        <input type="number" id="batch-concurrency-value" min="1" max="50" value="1"
               style="width:100%;padding:8px 12px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);font-size:14px"
               placeholder="输入并发数，如 5">
        <div style="margin-top:8px;color:var(--t2);font-size:12px">提示：并发数控制流水线同时执行的用例数量，过大会增加资源压力</div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = '批量修改并发数';
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchConcurrency()">提交</button>
    `;
}

/**
 * 提交批量修改并发数
 */
async function submitBatchConcurrency() {
    const value = parseInt(document.getElementById('batch-concurrency-value')?.value, 10);
    if (!Number.isInteger(value) || value < 1) {
        showToast('请输入有效的并发数（正整数）', 'error');
        return;
    }
    if (value > 50) {
        showToast('并发数不能超过 50', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: 'update_concurrency',
            values: value
        });
        if (result.error) {
            showToast('批量修改并发数失败: ' + result.error, 'error');
        } else {
            const succ = result.success?.length || 0;
            const fail = result.failed?.length || 0;
            showToast(`成功 ${succ} 条，失败 ${fail} 条`, fail > 0 ? 'warn' : 'success');
            if (succ > 0) {
                closeBatchEditModal();
                exitBatchMode();
                loadTestSuiteSuiteData(1, true);
            }
        }
    } catch (e) {
        showToast('批量修改并发数失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

/**
 * 打开批量"超时自动禁用"开关弹窗
 */
function openBatchOvertimeModal() {
    document.getElementById('batch-edit-modal-body').innerHTML = `
        <div style="margin-bottom:12px;color:var(--t2);font-size:13px">已选择 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线</div>
        <div style="display:flex;flex-direction:column;gap:10px">
            <label style="display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--bd);border-radius:8px;cursor:pointer">
                <input type="radio" name="batch-overtime-value" value="enable" checked style="cursor:pointer">
                <span style="color:var(--g);font-weight:600">⏱️ 开启</span>
                <span style="color:var(--t2);font-size:12px;margin-left:4px">执行超时后自动禁用流水线</span>
            </label>
            <label style="display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--bd);border-radius:8px;cursor:pointer">
                <input type="radio" name="batch-overtime-value" value="disable" style="cursor:pointer">
                <span style="color:var(--t2);font-weight:600">⛔ 关闭</span>
                <span style="color:var(--t2);font-size:12px;margin-left:4px">超时不会自动禁用流水线</span>
            </label>
        </div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = '批量修改"超时自动禁用"';
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchOvertime()">提交</button>
    `;
}

/**
 * 提交批量"超时自动禁用"开关
 */
async function submitBatchOvertime() {
    const value = document.querySelector('input[name="batch-overtime-value"]:checked')?.value;
    if (!value) {
        showToast('请选择开启或关闭', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: 'update_overtime_auto_disable',
            values: value
        });
        if (result.error) {
            showToast('批量修改"超时自动禁用"失败: ' + result.error, 'error');
        } else {
            const succ = result.success?.length || 0;
            const fail = result.failed?.length || 0;
            showToast(`成功 ${succ} 条，失败 ${fail} 条`, fail > 0 ? 'warn' : 'success');
            if (succ > 0) {
                closeBatchEditModal();
                exitBatchMode();
                loadTestSuiteSuiteData(1, true);
            }
        }
    } catch (e) {
        showToast('批量修改"超时自动禁用"失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

/**
 * 关闭批量编辑弹窗
 */
function closeBatchEditModal() {
    document.getElementById('batch-edit-modal').classList.remove('show');
    document.getElementById('batch-edit-modal-body').innerHTML = '';
}

/**
 * 打开"修改执行机标签"弹窗
 * 修改每条流水线里所有含执行机字段 task 的 node_label
 */
async function openBatchExecutorLabelModal() {
    document.getElementById('batch-edit-modal-title').textContent = '修改执行机标签';
    document.getElementById('batch-edit-modal-body').innerHTML = `
        <div style="margin-bottom:12px;color:var(--t2);font-size:13px">已选择 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线</div>
        <div style="margin-bottom:10px;font-size:13px;color:var(--t2)">将对每条流水线里的<strong style="color:var(--t)">所有执行步骤</strong>批量修改其"高级设置-运维环境-执行机"字段</div>
        <div style="margin-bottom:8px;font-size:13px;color:var(--t2)">执行机标签筛选</div>
        <input id="batch-exec-label-name" placeholder="例如：稳定性 / NGHCI / day2" value="稳定性" style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);font-size:13px;box-sizing:border-box;margin-bottom:12px" oninput="loadBatchExecutorList()">
        <div style="margin-bottom:8px;font-size:13px;color:var(--t2)">目标执行机</div>
        <select id="batch-exec-node-label" style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);font-size:13px;box-sizing:border-box">
            <option value="">加载中...</option>
        </select>
        <div id="batch-exec-detail" style="margin-top:8px;font-size:11px;color:var(--t2);line-height:1.5"></div>
    `;
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchExecutorLabel()">提交</button>
    `;
    loadBatchExecutorList();
}

/**
 * 拉取执行机列表（按 label_name 筛选）填到下拉里
 */
async function loadBatchExecutorList() {
    const labelInput = document.getElementById('batch-exec-label-name');
    const select = document.getElementById('batch-exec-node-label');
    const detail = document.getElementById('batch-exec-detail');
    if (!labelInput || !select) return;
    const label = labelInput.value.trim();
    select.innerHTML = '<option value="">加载中...</option>';
    detail.textContent = '';
    if (!label) return;

    const crhToken = getCrhToken();
    const crhAuth = getCrhAuth();
    if (!crhToken || !crhAuth) {
        select.innerHTML = '<option value="">需要 CRH 令牌</option>';
        detail.innerHTML = '请在 <a href="#/settings" style="color:var(--c)">设置页面</a> 配置 CRH 令牌和 IPD 令牌';
        return;
    }

    try {
        const resp = await fetch(`${window.location.origin}/api/pipelines/executors?label=${encodeURIComponent(label)}`, {
            headers: { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth }
        });
        const result = await resp.json();
        if (!result.success) {
            select.innerHTML = '<option value="">查询失败</option>';
            detail.textContent = result.error || '查询失败';
            return;
        }
        const groups = Array.isArray(result.data) ? result.data : [];
        if (groups.length === 0) {
            select.innerHTML = '<option value="">无匹配的执行机</option>';
            detail.textContent = `标签 "${label}" 下没有可用执行机`;
            return;
        }
        // 每个 group 有 label + node[]，下拉选项用 label 名称（即执行机标签名）
        const opts = [];
        for (const g of groups) {
            const nodeName = g.label || '';
            const nodeCount = Array.isArray(g.node) ? g.node.length : 0;
            opts.push(`<option value="${escapeHtml(nodeName)}">${escapeHtml(nodeName)} (${nodeCount} 节点)</option>`);
        }
        select.innerHTML = opts.join('');
        // 默认选 "稳定性-CI执行机"
        const defaultLabel = '稳定性-CI执行机';
        for (const opt of select.options) {
            if (opt.value === defaultLabel) { select.value = defaultLabel; break; }
        }
        detail.textContent = `共 ${groups.length} 个执行机标签`;
    } catch (e) {
        select.innerHTML = '<option value="">加载失败</option>';
        detail.textContent = e.message;
    }
}

/**
 * 提交批量修改执行机标签
 */
async function submitBatchExecutorLabel() {
    const select = document.getElementById('batch-exec-node-label');
    const nodeLabel = select?.value?.trim();
    if (!nodeLabel) {
        showToast('请选择目标执行机', 'error');
        return;
    }
    const crhToken = getCrhToken();
    const crhAuth = getCrhAuth();
    if (!crhToken || !crhAuth) {
        showToast('修改执行机标签需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: 'update_executor_label',
            values: { node_label: nodeLabel }
        }, { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth });
        if (result.error) {
            showToast('批量修改执行机标签失败: ' + result.error, 'error');
        } else {
            const succ = result.success?.length || 0;
            const fail = result.failed?.length || 0;
            if (fail > 0) {
                showToast(`成功 ${succ} 条，失败 ${fail} 条: ${result.failed[0]?.error || '未知'}`, 'warn');
            } else {
                showToast(`成功 ${succ} 条流水线`, 'success');
            }
            if (succ > 0) {
                closeBatchEditModal();
                exitBatchMode();
                loadTestSuiteSuiteData(1, true);
            }
        }
    } catch (e) {
        showToast('批量修改执行机标签失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

/**
 * 打开"删除环境定时任务"弹窗
 * 用户输入一个环境 IP，从所有选中流水线的 CRH timed_tasks 里把该环境对应的定时任务删掉
 * 6111 稳定性基线场景：用户可以用这个功能把"其他包含该环境定时任务的流水线"中该环境的任务删掉，
 *                     保留 6111 自己的（不选中 6111 的流水线即可）。
 */
function openBatchDeleteEnvTimedTasksModal() {
    document.getElementById('batch-edit-modal-title').textContent = '删除环境定时任务';
    document.getElementById('batch-edit-modal-body').innerHTML = `
        <div style="margin-bottom:12px;color:var(--t2);font-size:13px">已选择 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线</div>
        <div style="margin-bottom:10px;font-size:13px;color:var(--t2)">
            将对每条选中流水线，从其 CRH 定时任务里删除<strong style="color:var(--r)">指定环境</strong>对应的任务（按 <code>tag</code> 或 <code>ENV_VERSION</code> 变量匹配），其他环境的任务保留。
        </div>
        <div style="margin-bottom:8px;font-size:13px;color:var(--t2)">要删除的环境 IP</div>
        <input id="batch-del-env-timed-tasks-ip" placeholder="例如：198.51.100.99" style="width:100%;padding:8px;border:1px solid var(--bd);border-radius:6px;background:var(--bg);color:var(--t);font-family:ui-monospace,'SF Mono',monospace;font-size:12px;box-sizing:border-box;margin-bottom:12px">
        <div style="font-size:11px;color:var(--t2);line-height:1.5">
            提示：
            <ul style="margin:6px 0 0 18px;padding:0">
                <li>典型用法：先在流水线列表过滤出含该环境定时任务的流水线 → 选中除 6111 稳定性基线外的所有流水线 → 在此输入该环境 IP → 提交。</li>
                <li>未匹配到该环境任务的流水线会标 success 但显示"未匹配到任务"。</li>
                <li>需在 <a href="#/settings" style="color:var(--c)">设置页面</a> 配置 CRH 令牌和 IPD 令牌。</li>
            </ul>
        </div>
    `;
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchDeleteEnvTimedTasks()">提交</button>
    `;
}

/**
 * 提交删除环境定时任务
 */
async function submitBatchDeleteEnvTimedTasks() {
    const envIp = (document.getElementById('batch-del-env-timed-tasks-ip')?.value || '').trim();
    if (!envIp) {
        showToast('请输入要删除的环境 IP', 'error');
        return;
    }
    // 简单 IP 格式校验
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(envIp)) {
        showToast('环境 IP 格式不正确，应为 x.x.x.x', 'error');
        return;
    }
    const crhToken = getCrhToken();
    const crhAuth = getCrhAuth();
    if (!crhToken || !crhAuth) {
        showToast('删除定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
        return;
    }
    if (!confirm(`确认删除选中 ${batchSelectedIds.length} 条流水线中环境 ${envIp} 对应的定时任务？`)) return;

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: 'delete_env_timed_tasks',
            values: { env: envIp }
        }, { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth });
        if (result.error) {
            showToast('删除环境定时任务失败: ' + result.error, 'error');
        } else {
            const succ = result.success?.length || 0;
            const fail = result.failed?.length || 0;
            // 列出每条失败原因
            const lines = [`成功 ${succ} 条，失败 ${fail} 条`];
            (result.failed || []).forEach(f => {
                lines.push(`• ${f.name || f.id}: ${f.error}`);
            });
            if (fail > 0) {
                showToast(lines.join('\n'), 'error');
            } else {
                showToast(lines[0], 'success');
            }
            if (succ > 0) {
                closeBatchEditModal();
                exitBatchMode();
                loadTestSuiteSuiteData(1, true);
            }
        }
    } catch (e) {
        showToast('删除环境定时任务失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

/**
 * 打开修改测试人员弹窗（添加/删除合并）
 */
function openBatchTesterEditModal() {
    const body = document.getElementById('batch-edit-modal-body');
    body.innerHTML = `
        <div style="margin-bottom:12px">
            <div style="font-size:13px;color:var(--t2);margin-bottom:8px">操作类型</div>
            <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px">
                <label style="display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--bd);border-radius:8px;cursor:pointer">
                    <input type="radio" name="batch-tester-action" value="add" checked style="cursor:pointer">
                    <span style="color:var(--g);font-weight:600">➕ 添加</span>
                    <span style="color:var(--t2);font-size:12px;margin-left:4px">把输入的姓名合并到所选流水线的 tester 列表（去重）</span>
                </label>
                <label style="display:flex;align-items:center;gap:8px;padding:10px 12px;border:1px solid var(--bd);border-radius:8px;cursor:pointer">
                    <input type="radio" name="batch-tester-action" value="remove" style="cursor:pointer">
                    <span style="color:var(--r);font-weight:600">🚫 删除</span>
                    <span style="color:var(--t2);font-size:12px;margin-left:4px">从所选流水线的 tester 列表中移除匹配的姓名（大小写不敏感，子串匹配，如"许昌胜"可匹配"许昌胜00000"）</span>
                </label>
            </div>
            <div style="font-size:13px;color:var(--t2);margin-bottom:8px">测试人员姓名（每行一个，留空自动忽略）</div>
            <div id="batch-tester-inputs" style="display:flex;flex-direction:column;gap:6px">
                <input type="text" class="filter-input" placeholder="例如: 张三" style="width:100%">
            </div>
            <button onclick="addBatchTesterInput()" style="margin-top:8px;background:none;border:none;color:var(--c);cursor:pointer;font-size:13px">➕ 添加一行</button>
        </div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = '修改测试人员';
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchTesterEdit()">提交</button>
    `;
}

/**
 * 动态添加测试人员输入行
 */
function addBatchTesterInput() {
    const container = document.getElementById('batch-tester-inputs');
    if (!container) return;
    const div = document.createElement('div');
    div.innerHTML = `<input type="text" class="filter-input" placeholder="例如: 张三" style="width:100%">`;
    container.appendChild(div);
}

/**
 * 提交修改测试人员（根据所选 action 走 add_tester 或 remove_tester）
 */
async function submitBatchTesterEdit() {
    const actionEl = document.querySelector('input[name="batch-tester-action"]:checked');
    if (!actionEl) {
        showToast('请选择操作类型', 'error');
        return;
    }
    const action = actionEl.value;

    const inputs = document.querySelectorAll('#batch-tester-inputs .filter-input');
    const testers = Array.from(inputs).map(i => i.value.trim()).filter(v => v !== '');
    if (testers.length === 0) {
        showToast('请输入至少一个测试人员姓名', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: action === 'add' ? 'add_tester' : 'remove_tester',
            values: testers
        });
        if (result.error) {
            showToast(`批量${action === 'add' ? '添加' : '删除'}测试人员失败: ` + result.error, 'error');
        } else {
            showToast(`成功 ${result.success?.length || 0} 条，失败 ${result.failed?.length || 0} 条`, result.failed?.length > 0 ? 'warn' : 'success');
            closeBatchEditModal();
            exitBatchMode();
            loadTestSuiteSuiteData(1, true);
        }
    } catch (e) {
        showToast(`批量${action === 'add' ? '添加' : '删除'}测试人员失败: ` + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

/**
 * 打开分支编辑弹窗
 */
function openBatchBranchModal(type) {
    const label = type === 'ecloud' ? 'ecloud分支' : 'epoch分支';
    const placeholder = type === 'ecloud' ? '例如: develop/6.11.3' : '例如: main';
    const body = document.getElementById('batch-edit-modal-body');
    body.innerHTML = `
        <div style="margin-bottom:12px">
            <div style="font-size:13px;color:var(--t2);margin-bottom:8px">请输入新的${label}</div>
            <input type="text" id="batch-branch-input" class="filter-input" placeholder="${placeholder}" style="width:100%">
        </div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = `修改${label}`;
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchBranch('${type}')">提交</button>
    `;
}

/**
 * 提交分支修改
 */
async function submitBatchBranch(type) {
    const value = document.getElementById('batch-branch-input').value.trim();
    if (!value) {
        showToast('分支不能为空', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const action = type === 'ecloud' ? 'update_ecloud' : 'update_epoch';
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: action,
            values: value
        });
        if (result.error) {
            showToast(`批量修改${type === 'ecloud' ? 'ecloud' : 'epoch'}分支失败: ` + result.error, 'error');
        } else {
            showToast(`成功 ${result.success?.length || 0} 条，失败 ${result.failed?.length || 0} 条`, result.failed?.length > 0 ? 'warn' : 'success');
            closeBatchEditModal();
            exitBatchMode();
            loadTestSuiteSuiteData(1, true);
        }
    } catch (e) {
        showToast('批量修改分支失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

/**
 * 打开用例目录编辑弹窗
 */
function openBatchCatalogModal() {
    const body = document.getElementById('batch-edit-modal-body');
    body.innerHTML = `
        <div style="margin-bottom:12px">
            <div style="font-size:13px;color:var(--t2);margin-bottom:8px">请输入新的用例目录</div>
            <input type="text" id="batch-catalog-input" class="filter-input" placeholder="例如: e-cloud/am/cases/hci/scenario/..." style="width:100%">
        </div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = '修改用例目录';
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchCatalog()">提交</button>
    `;
}

/**
 * 提交用例目录修改
 */
async function submitBatchCatalog() {
    const value = document.getElementById('batch-catalog-input').value.trim();
    if (!value) {
        showToast('用例目录不能为空', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: 'update_catalog',
            values: value
        });
        if (result.error) {
            showToast('批量修改用例目录失败: ' + result.error, 'error');
        } else {
            showToast(`成功 ${result.success?.length || 0} 条，失败 ${result.failed?.length || 0} 条`, result.failed?.length > 0 ? 'warn' : 'success');
            closeBatchEditModal();
            exitBatchMode();
            loadTestSuiteSuiteData(1, true);
        }
    } catch (e) {
        showToast('批量修改用例目录失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

// ==================== 批量编辑定时任务 ====================

/**
 * 将相同配置（repo_url, branch, trigger_date, variables）不同触发时间的定时任务合并
 * 用于表格和详情页展示，避免信息冗余
 */
function mergeTimedTasksForDisplay(tasks) {
    if (!tasks || tasks.length === 0) return [];

    const WEEKDAY_MAP = ['日', '一', '二', '三', '四', '五', '六'];

    function groupKey(task) {
        const td = task.trigger_datetime || {};
        const days = (td.trigger_date || []).slice().sort((a, b) => a - b).join(',');
        const vars = (task.variables || []).slice().sort((a, b) => (a.name || '').localeCompare(b.name || ''))
            .map(v => `${v.name}=${v.value}`).join(';');
        return `${task.repo_url || ''}|${task.branch || ''}|${days}|${vars}`;
    }

    const groups = new Map();
    for (const task of tasks) {
        const key = groupKey(task);
        if (!groups.has(key)) {
            groups.set(key, { task, times: [] });
        }
        const time = (task.trigger_datetime || {}).trigger_time || '';
        if (time) groups.get(key).times.push(time);
    }

    const merged = [];
    for (const [, group] of groups) {
        const task = group.task;
        const times = [...new Set(group.times)].sort();
        const td = task.trigger_datetime || {};
        const days = td.trigger_date || [];
        const vars = task.variables || [];
        const envVar = vars.find(v => v.name === 'ENV_VERSION');
        const envIp = envVar ? envVar.value : '';
        const type = task.trigger_datetime_type || '';

        let scheduleText = '';
        const timeStr = times.join(',');
        if (type === 'week' && days.length > 0) {
            if (days.length === 7) {
                scheduleText = `每天 ${timeStr}`;
            } else {
                const dayNames = [...days].sort((a, b) => a - b).map(d => `周${WEEKDAY_MAP[d]}`);
                scheduleText = `${dayNames.join('')} ${timeStr}`;
            }
        } else if (type === 'day') {
            scheduleText = `每天 ${timeStr}`;
        } else {
            scheduleText = timeStr;
        }

        const display = envIp ? `${scheduleText}(${envIp})` : scheduleText;
        merged.push({ text: scheduleText, envIp, times, days: days.slice().sort((a, b) => a - b), type });
    }
    return merged;
}

/**
 * 渲染单条定时任务卡片 - 紧凑节奏指纹版
 * 解决 24 个时间戳拼接撑爆表格的问题
 */
function renderTimedTaskBadge(item) {
    const times = item.times || [];
    const envTag = item.envIp ? `<span style="color:#f59e0b;margin-left:6px">(${escapeHtml(item.envIp)})</span>` : '';

    const rhythm = analyzeTimeRhythm(times);
    const fingerprint = renderTimeFingerprint(times);

    const fullList = times.length > 0
        ? times.map(t => t.slice(0, 5)).join(' · ')
        : escapeHtml(item.text);
    const popover = `<div data-popover onclick="event.stopPropagation()" style="position:absolute;bottom:calc(100% + 4px);left:0;z-index:100;background:var(--bg2,#0b1220);border:1px solid var(--c);border-radius:6px;padding:8px 10px;font-size:11px;max-width:300px;box-shadow:0 4px 12px rgba(0,0,0,0.4);display:none;white-space:normal;line-height:1.5">
        <div style="font-weight:600;color:var(--c);margin-bottom:4px">完整触发时间 (${times.length} 个)</div>
        <div style="color:var(--t2);font-variant-numeric:tabular-nums">${fullList}</div>
    </div>`;

    return `
    <div style="position:relative;background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.25);border-radius:6px;padding:5px 8px;cursor:help"
         onmouseover="this.querySelector('[data-popover]').style.display='block'"
         onmouseout="this.querySelector('[data-popover]').style.display='none'">
        ${popover}
        <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
            <span style="font-size:11px;color:#3b82f6;font-weight:600">${escapeHtml(rhythm.summary)}</span>
            ${envTag}
        </div>
        ${fingerprint}
    </div>`;
}

/**
 * 分析时间节奏：识别等差序列
 */
function analyzeTimeRhythm(times) {
    if (!times || times.length === 0) return { type: 'empty', summary: '无' };

    const parsed = times.map(t => {
        const m = (t || '').match(/^(\d{2}):(\d{2})/);
        return m ? { h: parseInt(m[1], 10), min: parseInt(m[2], 10) } : null;
    }).filter(Boolean);

    if (parsed.length === 0) return { type: 'unknown', summary: '自定义' };

    const absMins = parsed.map(p => p.h * 60 + p.min).sort((a, b) => a - b);
    const intervals = [];
    for (let i = 1; i < absMins.length; i++) {
        intervals.push(absMins[i] - absMins[i - 1]);
    }

    const allEqual = intervals.length > 0 && intervals.every(v => v === intervals[0]);
    const count = parsed.length;

    if (allEqual) {
        const intervalMin = intervals[0];
        if (intervalMin === 60 && count === 24) return { type: 'hourly', summary: '⏰ 每小时 · 24 次/天' };
        if (intervalMin === 60) return { type: 'hourly', summary: `⏰ 每小时 · ${count} 次/天` };
        if (intervalMin === 30 && count === 48) return { type: 'half-hourly', summary: '⏰ 每半小时 · 48 次/天' };
        if (intervalMin === 15 && count === 96) return { type: 'quarterly', summary: '⏰ 每 15 分钟 · 96 次/天' };
        if (intervalMin >= 60 && intervalMin % 60 === 0) {
            const hours = intervalMin / 60;
            return { type: 'every-n-hours', summary: `⏰ 每 ${hours} 小时 · ${count} 次/天` };
        }
        return { type: 'interval', summary: `⏰ 每隔 ${intervalMin} 分钟 · ${count} 次/天` };
    }

    return { type: 'custom', summary: `⏰ 每天 ${count} 次` };
}

/**
 * 渲染 24 小时指纹条 - 24 格水平条，有触发的时段亮起
 */
function renderTimeFingerprint(times) {
    if (!times || times.length === 0) return '';
    const parsed = times.map(t => {
        const m = (t || '').match(/^(\d{2}):(\d{2})/);
        return m ? parseInt(m[1], 10) : null;
    }).filter(h => h !== null);

    const hourSet = new Set(parsed);
    const total = parsed.length;

    const cells = Array.from({ length: 24 }, (_, h) => {
        const on = hourSet.has(h);
        return `<div title="${String(h).padStart(2, '0')}:00 - ${String(h).padStart(2, '0')}:59" style="flex:1;height:14px;background:${on ? 'var(--c)' : 'rgba(139,148,158,0.10)'};border-radius:1px"></div>`;
    }).join('');

    return `
    <div style="display:flex;align-items:center;gap:6px">
        <div style="display:flex;gap:1px;flex:1">${cells}</div>
        <span style="font-size:10px;color:var(--t2);font-variant-numeric:tabular-nums;white-space:nowrap">${total}x</span>
    </div>`;
}

let batchTimedTasks = [];

const DEFAULT_TIMED_TASK = {
    repo_url: 'http://mq.code.sangfor.org/test/vtt/ftd/devops/tlx.git',
    branch: 'master',
    trigger_time: '18:00:00',
    trigger_date: [0, 1, 2, 3, 4, 5, 6],
    variables: [{ name: 'ENV_VERSION', value: '' }]
};

// ==================== 定时任务合并/展开 工具函数 ====================


/** 将 trigger_date 数组转为排序后的逗号分隔字符串 */
function triggerDateStr(dateArr) {
    return [...(dateArr || [])].sort((a, b) => a - b).join(',');
}

/** 将 variables 数组转为排序后的 key=value 分号分隔字符串 */
function variablesStr(vars) {
    return [...(vars || [])].sort((a, b) => (a.name || '').localeCompare(b.name || ''))
        .map(v => `${v.name || ''}=${v.value || ''}`).join(';');
}

/** 判断两个定时任务是否具有相同的公共参数（合并条件） */
function tasksHaveSameCommonFields(a, b) {
    return (a.repo_url || '') === (b.repo_url || '')
        && (a.branch || '') === (b.branch || '')
        && (a.tag || '') === (b.tag || '')
        && triggerDateStr(a.trigger_date) === triggerDateStr(b.trigger_date)
        && variablesStr(a.variables) === variablesStr(b.variables);
}

/**
 * 将相同公共参数的定时任务分组合并。
 * 合并条件：repo_url + branch + trigger_date + variables 完全相同。
 * 组内按 trigger_time 排序。
 * 从 CRH 拉取时，若 trigger_time 的 时:分 相同（秒可不同），也归入同一组。
 *
 * @param {Array} tasks - 原始定时任务数组（local format）
 * @returns {Array} 处理后的 batchTimedTasks 数组（合并态）
 */
function groupTimedTasks(tasks) {
    if (!tasks || tasks.length === 0) return [JSON.parse(JSON.stringify(DEFAULT_TIMED_TASK))];

    // 1. 按 (repo_url, branch, trigger_date, variables) 分组
    const groups = new Map();
    for (let i = 0; i < tasks.length; i++) {
        const t = tasks[i];
        let found = false;
        for (const [groupKey, group] of groups) {
            if (tasksHaveSameCommonFields(t, group[0])) {
                group.push({ ...t, _original_index: i + 1 });
                found = true;
                break;
            }
        }
        if (!found) {
            groups.set(i, [{ ...t, _original_index: i + 1 }]);
        }
    }

    // 2. 每组内按 trigger_time 的 时:分 进一步细分（秒不同也算同一组）
    const result = [];
    let groupNum = 0;

    for (const [, members] of groups) {
        groupNum++;

        if (members.length === 1) {
            // 单条，不合并，无 _group_id
            const t = members[0];
            result.push({
                repo_url: t.repo_url || '',
                branch: t.branch || 'master',
                trigger_time: t.trigger_time || '00:00:00',
                trigger_date: t.trigger_date || [0, 1, 2, 3, 4, 5, 6],
                variables: (t.variables || []).map(v => ({ name: v.name || '', value: v.value || '' })),
                tag: t.tag || '',
                is_active: t.is_active !== false,
                _crh_id: t._crh_id || null,
                _group_id: null,
                _expanded: false,
                _original_index: t._original_index
            });
        } else {
            // 多条，按 trigger_time 排序
            members.sort((a, b) => (a.trigger_time || '').localeCompare(b.trigger_time || ''));

            // 合并态：第一条为"父卡片"
            const parent = members[0];
            const triggerTimes = members.map(m => m.trigger_time || '');

            // 父卡片：trigger_time 为逗号拼接，_trigger_times 为展开后列表
            result.push({
                repo_url: parent.repo_url || '',
                branch: parent.branch || 'master',
                trigger_time: triggerTimes.join(','),
                trigger_date: parent.trigger_date || [0, 1, 2, 3, 4, 5, 6],
                variables: (parent.variables || []).map(v => ({ name: v.name || '', value: v.value || '' })),
                tag: parent.tag || '',
                is_active: parent.is_active !== false,
                _group_id: `group-${groupNum}`,
                _expanded: false,
                _trigger_times: triggerTimes,
                _original_members: members,
                _original_index: parent._original_index
            });
        }
    }

    return result;
}

const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六'];

// ==================== 定时任务快捷生成 ====================

/**
 * 渲染快捷生成区域 HTML
 */
function renderQuickGenerateArea() {
    const dateChecks = WEEKDAY_LABELS.map((d, i) =>
        `<label style="display:inline-flex;align-items:center;gap:2px;font-size:12px;cursor:pointer;margin-right:6px">
            <input type="checkbox" class="qg-date-cb" data-day="${i}" checked><span>周${d}</span>
        </label>`
    ).join('');

    return `
    <div id="quick-generate-area" style="background:var(--bg2);border:1px solid var(--bd);border-radius:8px;padding:12px;margin-bottom:12px">
        <div style="font-size:13px;font-weight:600;color:var(--t);margin-bottom:8px">快速生成定时任务</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">环境 (空格分隔)</label>
                <input type="text" id="qg-envs" placeholder="如：env1 env2 env3" oninput="updateQuickGenCount()"
                    style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
            </div>
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发时间 (逗号分隔)</label>
                <input type="text" id="qg-times" placeholder="如：18:00,22:00" oninput="updateQuickGenCount()"
                    style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
            </div>
        </div>
        <div style="margin-bottom:8px">
            <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发日期</label>
            <div style="padding:4px 0">${dateChecks}</div>
        </div>
        <div style="display:flex;align-items:center;gap:12px">
            <button class="btn btn-primary" onclick="onQuickGenerate()" id="qg-btn" disabled style="padding:6px 16px;font-size:12px">一键生成</button>
            <span id="qg-count-hint" style="color:var(--t2);font-size:12px">将生成 0 条定时任务</span>
        </div>
    </div>`;
}

/** 实时更新预计生成数量 */
function updateQuickGenCount() {
    const envs = document.getElementById('qg-envs')?.value.trim().split(/\s+/).filter(Boolean) || [];
    const times = document.getElementById('qg-times')?.value.trim().split(',').map(s => s.trim()).filter(Boolean) || [];
    const count = envs.length * times.length;
    document.getElementById('qg-count-hint').textContent = `将生成 ${count} 条定时任务`;
    document.getElementById('qg-btn').disabled = envs.length === 0 || times.length === 0;
}

/** 一键生成定时任务 */
function onQuickGenerate() {
    const envs = document.getElementById('qg-envs')?.value.trim().split(/\s+/).filter(Boolean) || [];
    const timesInput = document.getElementById('qg-times')?.value.trim() || '';
    // 兼容逗号、空格或混合分隔，支持无前导零
    const times = timesInput.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    if (envs.length === 0 || times.length === 0) {
        showToast('请填写环境和触发时间', 'error');
        return;
    }

    // 收集勾选的日期
    const dateCbs = document.querySelectorAll('.qg-date-cb:checked');
    const triggerDate = Array.from(dateCbs).map(cb => parseInt(cb.dataset.day));
    if (triggerDate.length === 0) {
        showToast('请至少选择一天', 'error');
        return;
    }

    // 校验时间格式
    const formattedTimes = times.map(t => {
        let parts = t.split(':');
        if (parts.length === 2) parts.push('00');
        parts = parts.map(p => p.padStart(2, '0'));
        return parts.join(':');
    });
    for (const ft of formattedTimes) {
        if (!/^\d{2}:\d{2}:\d{2}$/.test(ft)) {
            showToast(`触发时间 "${ft}" 格式错误，应为 HH:MM 或 HH:MM:SS`, 'error');
            return;
        }
    }

    // 生成新任务（不清空已有任务）
    // 跨环境错峰：每个环境偏移 envIdx × 5 分钟，避免 CRH /pipeline/save 因 trigger_time
    // 在流水线内重复而静默丢弃任务（后端 commit 893a913 已加前置硬校验直接拒绝）。
    const newTasks = [];
    const taskSrcTime = new Map(); // task ref -> 原始未偏移时间，仅用于冲突报错
    for (let envIdx = 0; envIdx < envs.length; envIdx++) {
        const env = envs[envIdx];
        const envOffset = envIdx * SCENE_TIMED_ENV_OFFSET_MINUTES;
        for (const ft of formattedTimes) {
            const offsetTime = addMinutesToTime(ft, envOffset);
            const task = {
                repo_url: DEFAULT_TIMED_TASK.repo_url,
                branch: DEFAULT_TIMED_TASK.branch,
                trigger_time: offsetTime,
                trigger_date: [...triggerDate],
                variables: [
                    { name: 'ENV_VERSION', value: env },
                    { name: 'custom_tag', value: env }
                ],
                tag: env,
                is_active: true
            };
            newTasks.push(task);
            taskSrcTime.set(task, ft);
        }
    }

    // 新任务内部冲突检测（同 onQuickGenerate 生成集内部偏移后撞）
    const newSeenTime = new Map(); // trigger_time -> { env, srcTime }
    for (const t of newTasks) {
        const prev = newSeenTime.get(t.trigger_time);
        if (prev) {
            const curSrc = taskSrcTime.get(t);
            showToast(`触发时间冲突：环境 "${prev.env}" 的 ${prev.srcTime}（偏移后 ${t.trigger_time}）与环境 "${t.tag}" 的 ${curSrc}（偏移后 ${t.trigger_time}）相同。请将时间间隔调至 ≥${SCENE_TIMED_ENV_OFFSET_MINUTES} 分钟或减少环境数。`, 'error');
            return;
        }
        newSeenTime.set(t.trigger_time, { env: t.tag, srcTime: taskSrcTime.get(t) });
    }

    // 与已有任务冲突检测：相同 trigger_time 视为冲突，跳过新任务并收集到 conflictList
    // 冲突维度只看 trigger_time（CRH 在同一条流水线内 trigger_time 唯一）。
    // 已有任务的 trigger_time 可能是逗号分隔的多时间合并，需拆开比对。
    const existingTimes = new Set();
    for (const t of batchTimedTasks) {
        for (const time of String(t.trigger_time || '').split(',').map(x => x.trim()).filter(Boolean)) {
            existingTimes.add(time);
        }
    }
    const accepted = [];
    const conflicts = [];
    for (const t of newTasks) {
        if (existingTimes.has(t.trigger_time)) {
            conflicts.push({ env: t.tag, srcTime: taskSrcTime.get(t), offsetTime: t.trigger_time });
        } else {
            accepted.push(t);
            existingTimes.add(t.trigger_time);
        }
    }

    if (accepted.length === 0) {
        const detail = conflicts.map(c => `${c.env}@${c.srcTime}(→${c.offsetTime})`).join('、');
        showToast(`所有 ${conflicts.length} 条新任务均与现有定时任务 trigger_time 冲突，已全部跳过：${detail}`, 'error');
        return;
    }

    batchTimedTasks = groupTimedTasks([...batchTimedTasks, ...accepted]);
    renderTimedTasksList();
    const totalCount = batchTimedTasks.length;
    const addedCount = accepted.length;
    document.getElementById('qg-count-hint').textContent = `已追加 ${addedCount} 条，共 ${totalCount} 条定时任务`;
    if (conflicts.length > 0) {
        const detail = conflicts.map(c => `${c.env}@${c.srcTime}(→${c.offsetTime})`).join('、');
        showToast(`追加 ${addedCount} 条（共 ${totalCount}），跳过 ${conflicts.length} 条冲突：${detail}`, 'info');
    } else {
        showToast(`已追加 ${addedCount} 条定时任务（共 ${totalCount}，跨环境按 ${SCENE_TIMED_ENV_OFFSET_MINUTES} 分钟错峰）`, 'success');
    }
}

/**
 * 渲染定时任务卡片。
 * 合并态：task 有 _group_id 且 _trigger_times 且长度>1，显示合并标题 + 所有触发时间（只读）
 * 展开态：task 有 _group_id 但无 _trigger_times，显示单条编辑 + [合并] 标记
 * 普通态：task 无 _group_id，显示单条编辑
 */
function renderTimedTaskCard(task, index) {
    const dateChecks = WEEKDAY_LABELS.map((d, i) => {
        const checked = task.trigger_date.includes(i) ? 'checked' : '';
        return `<label style="display:inline-flex;align-items:center;gap:2px;font-size:12px;cursor:pointer;margin-right:6px"><input type="checkbox" class="tt-date-cb" data-idx="${index}" data-day="${i}" ${checked}><span>周${d}</span></label>`;
    }).join('');

    const varRows = (task.variables || []).map((v, vi) => `
        <div style="display:flex;gap:6px;align-items:center;margin-bottom:4px">
            <input type="text" class="tt-var-name" data-idx="${index}" data-vi="${vi}" value="${escapeHtml(v.name || '')}" placeholder="变量名" style="width:120px;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px">
            <input type="text" class="tt-var-value" data-idx="${index}" data-vi="${vi}" value="${escapeHtml(v.value || '')}" placeholder="变量值" style="flex:1;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px">
            <button onclick="removeTimedTaskVariable(${index}, ${vi})" style="background:none;border:none;color:var(--r);cursor:pointer;font-size:14px;padding:2px 4px" title="删除变量" aria-label="删除变量"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
        </div>
    `).join('');

    // --- 合并态 ---
    if (task._group_id && task._trigger_times && task._trigger_times.length > 1) {
        const members = task._original_members || [];
        const groupNums = members.map((m, i) => `#${m._original_index || (i + 1)}`).join(' ');
        const timesList = task._trigger_times.map((t, i) =>
            `<span style="display:inline-flex;align-items:center;gap:3px;margin:2px 4px 2px 0;font-size:12px;padding:2px 6px;background:var(--bg);border:1px solid var(--bd);border-radius:4px">${escapeHtml(t)} <button onclick="removeTimedTaskTime(${index}, ${i})" style="background:none;border:none;color:var(--r);cursor:pointer;font-size:11px;padding:0 2px" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button></span>`
        ).join('');

        return `
        <div class="tt-card tt-card-merged" data-idx="${index}" style="background:var(--bg2);border:1px solid var(--bd);border-radius:8px;padding:12px;margin-bottom:10px;position:relative">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                <span style="font-size:13px;font-weight:600;color:var(--t)">定时任务 ${groupNums}</span>
                <div style="display:flex;gap:6px">
                    <button onclick="copyTimedTask(${index})" style="background:rgba(59,130,246,0.15);border:none;color:#3b82f6;border-radius:4px;cursor:pointer;font-size:11px;padding:3px 8px" title="复制">复制</button>
                    <button onclick="removeTimedTask(${index})" style="background:rgba(239,68,68,0.15);border:none;color:var(--r);border-radius:4px;cursor:pointer;font-size:11px;padding:3px 8px" title="删除">删除</button>
                </div>
            </div>
            <div style="margin-bottom:8px;padding:6px 8px;background:var(--bg);border-radius:4px">
                <div style="color:var(--t2);font-size:11px;margin-bottom:3px">触发时间</div>
                <div style="display:flex;flex-wrap:wrap;align-items:center;margin-bottom:4px">${timesList}<button onclick="addTimedTaskTime(${index})" style="background:none;border:1px dashed var(--bd);color:var(--t2);border-radius:4px;cursor:pointer;font-size:11px;padding:2px 8px">+ 添加</button></div>
                <div id="tt-time-input-${index}" style="display:none;margin-top:4px">
                    <div style="display:flex;gap:4px;align-items:center">
                        <input type="text" class="tt-new-time-input" data-idx="${index}" placeholder="HH:MM:SS" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box" onkeydown="if(event.key==='Enter'){confirmAddTimedTaskTime(${index})}">
                        <button onclick="confirmAddTimedTaskTime(${index})" style="background:rgba(59,130,246,0.15);border:none;color:#3b82f6;border-radius:4px;cursor:pointer;font-size:11px;padding:2px 8px">添加</button>
                        <button onclick="document.getElementById('tt-time-input-${index}').style.display='none'" style="background:rgba(239,68,68,0.15);border:none;color:var(--r);border-radius:4px;cursor:pointer;font-size:11px;padding:2px 8px">取消</button>
                    </div>
                </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:8px">
                <div>
                    <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">代码仓库</label>
                    <input type="text" class="tt-repo" data-idx="${index}" value="${escapeHtml(task.repo_url || '')}" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
                </div>
                <div>
                    <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发分支</label>
                    <input type="text" class="tt-branch" data-idx="${index}" value="${escapeHtml(task.branch || '')}" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
                </div>
                <div>
                    <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">标签值</label>
                    <input type="text" class="tt-tag" data-idx="${index}" value="${escapeHtml(task.tag || '')}" placeholder="可选" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
                </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
                <div>
                    <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发日期</label>
                    <div style="padding:4px 0">${dateChecks}</div>
                </div>
            </div>
            <div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                    <label style="color:var(--t2);font-size:11px">参数变量</label>
                    <button onclick="addTimedTaskVariable(${index})" style="background:none;border:none;color:#3b82f6;cursor:pointer;font-size:11px;padding:2px 4px">+ 添加变量</button>
                </div>
                <div class="tt-vars" data-idx="${index}">${varRows || '<span style="color:var(--t2);font-size:11px">无变量</span>'}</div>
            </div>
        </div>`;
    }

    // --- 展开态 / 普通态 ---
    return `
    <div class="tt-card" data-idx="${index}" style="background:var(--bg2);border:1px solid var(--bd);border-radius:8px;padding:12px;margin-bottom:10px;position:relative">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <span style="font-size:13px;font-weight:600;color:var(--t)">定时任务 #${task._original_index || (index + 1)}</span>
            <div style="display:flex;gap:6px">
                <button onclick="copyTimedTask(${index})" style="background:rgba(59,130,246,0.15);border:none;color:#3b82f6;border-radius:4px;cursor:pointer;font-size:11px;padding:3px 8px" title="复制">复制</button>
                <button onclick="removeTimedTask(${index})" style="background:rgba(239,68,68,0.15);border:none;color:var(--r);border-radius:4px;cursor:pointer;font-size:11px;padding:3px 8px" title="删除">删除</button>
            </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发时间</label>
                <input type="text" class="tt-time" data-idx="${index}" value="${task.trigger_time || '18:00:00'}" placeholder="HH:MM:SS" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
            </div>
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发日期</label>
                <div style="padding:4px 0">${dateChecks}</div>
            </div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:8px">
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">代码仓库</label>
                <input type="text" class="tt-repo" data-idx="${index}" value="${escapeHtml(task.repo_url || '')}" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
            </div>
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发分支</label>
                <input type="text" class="tt-branch" data-idx="${index}" value="${escapeHtml(task.branch || '')}" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
            </div>
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">标签值</label>
                <input type="text" class="tt-tag" data-idx="${index}" value="${escapeHtml(task.tag || '')}" placeholder="可选" style="width:100%;padding:4px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
            </div>
        </div>
        <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                <label style="color:var(--t2);font-size:11px">参数变量</label>
                <button onclick="addTimedTaskVariable(${index})" style="background:none;border:none;color:#3b82f6;cursor:pointer;font-size:11px;padding:2px 4px">+ 添加变量</button>
            </div>
            <div class="tt-vars" data-idx="${index}">${varRows || '<span style="color:var(--t2);font-size:11px">无变量</span>'}</div>
        </div>
    </div>`;
}


/**
 * 展开态编辑公共字段时同步到同组其他卡片。
 * 在 syncTimedTasksFromUI 后调用。
 */
function syncGroupCommonFields(fromIndex) {
    const fromTask = batchTimedTasks[fromIndex];
    if (!fromTask || !fromTask._group_id) return;

    const groupId = fromTask._group_id;
    const group = batchTimedTasks.filter(t => t._group_id === groupId);
    if (group.length < 2) return;

    const commonFields = {
        repo_url: fromTask.repo_url,
        branch: fromTask.branch,
        tag: fromTask.tag,
        trigger_date: [...fromTask.trigger_date],
        variables: JSON.parse(JSON.stringify(fromTask.variables || []))
    };

    group.forEach(t => {
        if (t !== fromTask) {
            t.repo_url = commonFields.repo_url;
            t.branch = commonFields.branch;
            t.tag = commonFields.tag;
            t.trigger_date = commonFields.trigger_date;
            t.variables = commonFields.variables;
        }
    });
}

function renderTimedTasksList() {
    const container = document.getElementById('batch-tt-list');
    if (!container) return;
    container.innerHTML = batchTimedTasks.length === 0
        ? '<div style="text-align:center;color:var(--t2);font-size:13px;padding:20px">暂无定时任务，点击下方按钮添加</div>'
        : batchTimedTasks.map((t, i) => renderTimedTaskCard(t, i)).join('');
    updateTimedTaskControlBar();
}

function addTimedTask() {
    syncTimedTasksFromUI();
    batchTimedTasks.push(JSON.parse(JSON.stringify(DEFAULT_TIMED_TASK)));
    renderTimedTasksList();
}

function copyTimedTask(index) {
    syncTimedTasksFromUI();
    const source = batchTimedTasks[index];
    if (!source) return;
    const copy = JSON.parse(JSON.stringify(source));
    delete copy._crh_id;  // 复制的任务视为新增，不保留CRH任务ID
    batchTimedTasks.push(copy);
    renderTimedTasksList();
}

function removeTimedTask(index) {
    syncTimedTasksFromUI();
    batchTimedTasks.splice(index, 1);
    renderTimedTasksList();
}

/** 合并态：删除某条触发时间 */
function removeTimedTaskTime(index, timeIndex) {
    syncTimedTasksFromUI();
    const task = batchTimedTasks[index];
    if (!task || !task._trigger_times) return;
    task._trigger_times.splice(timeIndex, 1);
    // 同步 trigger_time 逗号字符串
    task.trigger_time = task._trigger_times.join(',');
    // 同步 _original_members 对应成员的时间
    const members = task._original_members || [];
    if (members[timeIndex]) {
        const time = task._trigger_times[timeIndex] || members[timeIndex].trigger_time;
        if (members[timeIndex]) members[timeIndex].trigger_time = time;
    }
    renderTimedTasksList();
}

/** 合并态：添加新触发时间，弹出输入框 */
function addTimedTaskTime(index) {
    syncTimedTasksFromUI();
    const task = batchTimedTasks[index];
    if (!task || !task._trigger_times) return;
    const inputDiv = document.getElementById(`tt-time-input-${index}`);
    if (inputDiv) {
        inputDiv.style.display = 'block';
        const input = inputDiv.querySelector('.tt-new-time-input');
        if (input) input.focus();
    }
}

/** 合并态：确认添加新时间 */
function confirmAddTimedTaskTime(index) {
    syncTimedTasksFromUI();
    const task = batchTimedTasks[index];
    if (!task || !task._trigger_times) return;
    const inputDiv = document.getElementById(`tt-time-input-${index}`);
    if (!inputDiv) return;
    const input = inputDiv.querySelector('.tt-new-time-input');
    if (!input) return;
    const newTime = input.value.trim();
    if (!newTime || !/^\d{2}:\d{2}:\d{2}$/.test(newTime)) {
        showToast(`触发时间格式错误，应为 HH:MM:SS`, 'error');
        return;
    }
    // 检查是否已存在
    if (task._trigger_times.includes(newTime)) {
        showToast(`触发时间 ${newTime} 已存在`, 'warn');
        return;
    }
    task._trigger_times.push(newTime);
    task._trigger_times.sort();
    task.trigger_time = task._trigger_times.join(',');
    inputDiv.style.display = 'none';
    input.value = '';
    renderTimedTasksList();
}


/** 更新全局控制按钮显隐 */
function updateTimedTaskControlBar() {
    const bar = document.getElementById('tt-control-bar');
    const expandBtn = document.getElementById('tt-expand-all-btn');
    const collapseBtn = document.getElementById('tt-collapse-all-btn');
    if (!bar) return;

    const hasMerged = batchTimedTasks.some(t => t._group_id && t._trigger_times && t._trigger_times.length > 1);
    const hasExpanded = batchTimedTasks.some(t => t._group_id && !t._trigger_times);

    bar.style.display = 'flex';
    if (expandBtn) expandBtn.style.display = hasMerged ? 'inline-block' : 'none';
    if (collapseBtn) collapseBtn.style.display = hasExpanded ? 'inline-block' : 'none';
}

/** 全部展开：将所有合并态卡片展开 */
function expandAllTimedTasks() {
    syncTimedTasksFromUI();
    // 从后往前展开，避免 index 偏移
    for (let i = batchTimedTasks.length - 1; i >= 0; i--) {
        const task = batchTimedTasks[i];
        if (task && task._group_id && task._trigger_times && task._trigger_times.length > 1) {
            const groupId = task._group_id;
            const originalMembers = task._original_members || [];
            originalMembers.forEach((m, mi) => {
                m.tag = task.tag || '';
                m.repo_url = task.repo_url || '';
                m.branch = task.branch || 'master';
                m.trigger_date = [...task.trigger_date];
                m.variables = (task.variables || []).map(v => ({ name: v.name || '', value: v.value || '' }));
            });
            const expanded = task._trigger_times.map((time, ei) => {
                const original = originalMembers[ei] || {};
                return {
                    repo_url: task.repo_url || (original.repo_url || ''),
                    branch: task.branch || (original.branch || 'master'),
                    tag: task.tag || (original.tag || ''),
                    trigger_time: time,
                    trigger_date: [...task.trigger_date],
                    variables: (task.variables || []).map(v => ({ name: v.name || '', value: v.value || '' })),
                    is_active: original.is_active !== false,
                    _crh_id: original._crh_id || null,
                    _group_id: groupId,
                    _expanded: false,
                    _original_index: original._original_index || (ei + 1)
                };
            });
            batchTimedTasks.splice(i, 1, ...expanded);
        }
    }
    renderTimedTasksList();
}

/** 全部合并：将所有展开态卡片合并回合并态 */
function collapseAllTimedTasks() {
    syncTimedTasksFromUI();
    // 按 group_id 分组
    const groups = new Map();
    batchTimedTasks.forEach(t => {
        if (t && t._group_id) {
            if (!groups.has(t._group_id)) groups.set(t._group_id, []);
            groups.get(t._group_id).push(t);
        }
    });

    const result = [];
    const seenGroups = new Set();
    for (const task of batchTimedTasks) {
        if (!task || !task._group_id) {
            result.push(task);
            continue;
        }
        if (seenGroups.has(task._group_id)) continue;
        seenGroups.add(task._group_id);

        const group = groups.get(task._group_id);
        if (!group || group.length <= 1) {
            // 只有一个或没有 members，保持原样
            result.push(task);
            continue;
        }

        // 合并为一个合并态卡片
        const merged = {
            repo_url: group[0].repo_url || '',
            branch: group[0].branch || 'master',
            tag: group[0].tag || '',
            trigger_time: group.map(x => x.trigger_time || '').sort().join(','),
            trigger_date: [...group[0].trigger_date],
            variables: JSON.parse(JSON.stringify(group[0].variables || [])),
            is_active: group[0].is_active !== false,
            _group_id: task._group_id,
            _expanded: false,
            _trigger_times: group.map(x => x.trigger_time || '').sort().filter(Boolean),
            _original_members: group.map((x, i) => ({
                repo_url: x.repo_url || '',
                branch: x.branch || '',
                trigger_time: x.trigger_time || '',
                _crh_id: x._crh_id || null,
                tag: x.tag || '',
                is_active: x.is_active !== false,
                _original_index: x._original_index || (i + 1)
            })),
            _original_index: group[0]._original_index
        };
        result.push(merged);
    }
    batchTimedTasks = result;
    renderTimedTasksList();
}

function addTimedTaskVariable(taskIndex) {
    syncTimedTasksFromUI();
    if (!batchTimedTasks[taskIndex]) return;
    batchTimedTasks[taskIndex].variables.push({ name: '', value: '' });
    renderTimedTasksList();
}

function removeTimedTaskVariable(taskIndex, varIndex) {
    syncTimedTasksFromUI();
    if (!batchTimedTasks[taskIndex]) return;
    batchTimedTasks[taskIndex].variables.splice(varIndex, 1);
    renderTimedTasksList();
}

function syncTimedTasksFromUI() {
    document.querySelectorAll('.tt-date-cb').forEach(cb => {
        const idx = parseInt(cb.dataset.idx);
        const day = parseInt(cb.dataset.day);
        if (batchTimedTasks[idx]) {
            if (cb.checked && !batchTimedTasks[idx].trigger_date.includes(day)) {
                batchTimedTasks[idx].trigger_date.push(day);
            } else if (!cb.checked) {
                batchTimedTasks[idx].trigger_date = batchTimedTasks[idx].trigger_date.filter(d => d !== day);
            }
        }
    });
    document.querySelectorAll('.tt-repo').forEach(el => {
        const idx = parseInt(el.dataset.idx);
        if (batchTimedTasks[idx]) batchTimedTasks[idx].repo_url = el.value;
    });
    document.querySelectorAll('.tt-branch').forEach(el => {
        const idx = parseInt(el.dataset.idx);
        if (batchTimedTasks[idx]) batchTimedTasks[idx].branch = el.value;
    });
    document.querySelectorAll('.tt-tag').forEach(el => {
        const idx = parseInt(el.dataset.idx);
        if (batchTimedTasks[idx]) batchTimedTasks[idx].tag = el.value;
    });
    document.querySelectorAll('.tt-time').forEach(el => {
        const idx = parseInt(el.dataset.idx);
        if (batchTimedTasks[idx]) batchTimedTasks[idx].trigger_time = el.value;
    });
    document.querySelectorAll('.tt-var-name').forEach(el => {
        const idx = parseInt(el.dataset.idx);
        const vi = parseInt(el.dataset.vi);
        if (batchTimedTasks[idx] && batchTimedTasks[idx].variables[vi]) {
            batchTimedTasks[idx].variables[vi].name = el.value;
        }
    });
    document.querySelectorAll('.tt-var-value').forEach(el => {
        const idx = parseInt(el.dataset.idx);
        const vi = parseInt(el.dataset.vi);
        if (batchTimedTasks[idx] && batchTimedTasks[idx].variables[vi]) {
            batchTimedTasks[idx].variables[vi].value = el.value;
        }
    });
    // 展开态：公共字段同步到同组其他卡片
    batchTimedTasks.forEach((t, idx) => {
        if (t._group_id) {
            syncGroupCommonFields(idx);
        }
    });
    // 合并态：同步 _trigger_times 从 trigger_time 逗号字符串
    batchTimedTasks.forEach(t => {
        if (t._group_id && t._trigger_times && t.trigger_time) {
            t._trigger_times = t.trigger_time.split(',').map(s => s.trim()).filter(Boolean);
        }
    });
}

/**
 * 提交前修复触发时间冲突。
 * CRH 有唯一性约束：pipeline_id + repo_url + branch + tag + trigger_datetime 不能重复。
 * 多条任务的 trigger_time 完全相同时，自动给秒数 +1/+2/+3...
 */
function autoResolveTimeConflicts(tasks) {
    const groups = new Map();
    tasks.forEach((t, i) => {
        const tm = t.trigger_datetime || {};
        const key = `${t.repo_url || ''}|${t.branch || ''}|${t.tag || ''}|${tm.trigger_time ? tm.trigger_time.slice(0, 5) : ''}`;
        const second = tm.trigger_time ? parseInt(tm.trigger_time.slice(-2)) : 0;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({ ...t, index: i, second });
    });

    groups.forEach(group => {
        // 按秒排序
        group.sort((a, b) => a.second - b.second);
        const baseSecond = group[0].second;
        group.forEach((t, i) => {
            const newSecond = Math.min(baseSecond + i, 59); // 不能超过 59
            const newTime = t.trigger_datetime.trigger_time.slice(0, -2) + String(newSecond).padStart(2, '0');
            tasks[t.index] = { ...t, trigger_datetime: { ...t.trigger_datetime, trigger_time: newTime } };
        });
    });

    return tasks;
}

function openBatchTimedTasksModal() {
    // 单选时显示该流水线的真实定时任务（自动分组），多选时使用默认值
    if (batchSelectedIds.length === 1) {
        const pipeline = testSuiteSuiteAllData.find(p => p.id === batchSelectedIds[0]);
        if (pipeline && pipeline.timed_tasks && pipeline.timed_tasks.length > 0) {
            batchTimedTasks = pipeline.timed_tasks.map(t => crhTimedTaskToLocal(t));
            batchTimedTasks = groupTimedTasks(batchTimedTasks);
        } else {
            batchTimedTasks = [JSON.parse(JSON.stringify(DEFAULT_TIMED_TASK))];
        }
    } else {
        batchTimedTasks = [JSON.parse(JSON.stringify(DEFAULT_TIMED_TASK))];
    }

    const modal = document.querySelector('#batch-edit-modal .modal-content');
    if (modal) modal.style.maxWidth = '700px';

    const body = document.getElementById('batch-edit-modal-body');
    body.innerHTML = `
        <div style="margin-bottom:10px;color:var(--t2);font-size:12px">将覆盖选中 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线的所有定时任务</div>
        ${renderQuickGenerateArea()}
        <div id="batch-tt-list">
            <div id="tt-control-bar" style="display:none;justify-content:center;gap:8px;margin-bottom:8px">
                <button id="tt-expand-all-btn" onclick="expandAllTimedTasks()" style="background:rgba(59,130,246,0.15);border:none;color:#3b82f6;border-radius:4px;cursor:pointer;font-size:12px;padding:5px 14px;display:none">全部展开</button>
                <button id="tt-collapse-all-btn" onclick="collapseAllTimedTasks()" style="background:rgba(59,130,246,0.15);border:none;color:#3b82f6;border-radius:4px;cursor:pointer;font-size:12px;padding:5px 14px;display:none">全部合并</button>
            </div>
        </div>
        <dfx-button onclick="addTimedTask()" data-kind="default" data-label="+ 添加定时任务"></dfx-button>
    `;
    renderTimedTasksList();

    document.getElementById('batch-edit-modal-title').textContent = '修改定时任务';
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchTimedTasks()">提交</button>
    `;
}

// CRH格式的定时任务转换为前端编辑格式
function crhTimedTaskToLocal(crhTask) {
    const td = crhTask.trigger_datetime || {};
    return {
        repo_url: crhTask.repo_url || '',
        branch: crhTask.branch || 'master',
        trigger_time: td.trigger_time || '00:00:00',
        trigger_date: td.trigger_date || [0, 1, 2, 3, 4, 5, 6],
        variables: (crhTask.variables || []).map(v => ({ name: v.name || '', value: v.value || '' })),
        tag: crhTask.tag || '',
        is_active: crhTask.is_active !== false,
        _crh_id: crhTask.id  // 保留CRH任务ID，用于后续更新
    };
}

async function submitBatchTimedTasks() {
    syncTimedTasksFromUI();

    // 校验：支持逗号分隔的多个触发时间
    for (let i = 0; i < batchTimedTasks.length; i++) {
        const t = batchTimedTasks[i];
        if (!t.trigger_time) {
            showToast(`定时任务 #${i + 1}: 触发时间不能为空`, 'error');
            return;
        }
        const times = t.trigger_time.split(',').map(s => s.trim()).filter(Boolean);
        for (const time of times) {
            if (!/^\d{2}:\d{2}:\d{2}$/.test(time)) {
                showToast(`定时任务 #${i + 1}: 触发时间 "${time}" 格式错误，应为 HH:MM:SS`, 'error');
                return;
            }
        }
        if (t.trigger_date.length === 0) {
            showToast(`定时任务 #${i + 1}: 请至少选择一天`, 'error');
            return;
        }
    }

    // 拆分：每个触发时间生成独立的 timed_task 对象
    let tasks = [];
    for (const t of batchTimedTasks) {
        const times = [...new Set(t.trigger_time.split(',').map(s => s.trim()).filter(Boolean))].sort();
        for (const time of times) {
            const task = {
                branch: t.branch || 'master',
                tag: t.tag || '',
                repo_url: t.repo_url || '',
                is_active: t.is_active !== false,
                trigger_datetime_type: 'week',
                trigger_datetime: {
                    trigger_date: [...t.trigger_date].sort((a, b) => a - b),
                    trigger_time: time
                },
                variables: (t.variables || []).filter(v => v.name).map(v => ({ name: v.name, value: v.value }))
            };
            // 保留CRH任务ID（仅单选时从CRH获取的原始任务有此ID）
            if (t._crh_id && times.length === 1) {
                task.id = t._crh_id;
            }
            tasks.push(task);
        }
    }

    // 触发时间冲突自动去重
    tasks = autoResolveTimeConflicts(tasks);

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    // 检查CRH Token
    const crhToken = getCrhToken();
    const crhAuth = getCrhAuth();
    if (!crhToken || !crhAuth) {
        showToast('修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
        btn.disabled = false;
        btn.textContent = '提交';
        return;
    }

    try {
        const result = await api.post('/api/pipelines/batch-edit', {
            pipeline_ids: batchSelectedIds,
            action: 'update_timed_tasks',
            timed_tasks: tasks
        }, { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth });
        if (result.error) {
            showToast('批量修改定时任务失败: ' + result.error, 'error');
        } else {
            // 检查是否有 CRH Token 相关错误（精确匹配 token/令牌 关键字）
            const tokenErrors = (result.failed || []).filter(f => f.error && /token|令牌/i.test(f.error));
            if (tokenErrors.length > 0) {
                showToast(`部分流水线需要 CRH Token（${tokenErrors.length} 条）：${tokenErrors[0].error}`, 'warn');
            } else if (result.failed && result.failed.length > 0) {
                showToast(`成功 ${result.success?.length || 0} 条，失败 ${result.failed.length} 条: ${result.failed[0].error || '未知'}`, 'warn');
            } else {
                showToast(`成功 ${result.success?.length || 0} 条流水线`, 'success');
            }
            closeBatchEditModal();
            exitBatchMode();
            loadTestSuiteSuiteData(1, true);
        }
    } catch (e) {
        showToast('批量修改定时任务失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

// ============================================================
// 批量移动流水线路径（调用 CRH pipeline/clone copy=false）
// ============================================================

let batchMoveTreeData = [];        // 从 CRH 拉取的树
let batchMoveSelectedNode = null;  // { id, path }
let batchMoveProduct = 'HCI';
let batchMoveVersion = '';
let batchMoveProductOptions = [];  // [{name, versions: []}]

async function ensureBatchMoveProductOptions() {
    try {
        const result = await api.get('/api/crh/product-tree');
        if (result && result.code === 0 && Array.isArray(result.data)) {
            batchMoveProductOptions = result.data;
        }
    } catch (e) {
        console.warn('[批量移动] 拉取产品列表失败:', e.message);
    }
}

function openBatchMoveModal() {
    batchMoveTreeData = [];
    batchMoveSelectedNode = null;

    // 从勾选的第一条流水线取 product+version 作为默认值
    const firstId = batchSelectedIds[0];
    const firstRow = testSuiteSuiteAllData.find(r => r.id === firstId);
    batchMoveProduct = (firstRow && firstRow.product) || 'HCI';
    batchMoveVersion = (firstRow && firstRow.version) || '';

    ensureBatchMoveProductOptions().then(() => {
        // 如果默认 product 不在 product_dir 列表里（或为空），用第一个候选项兜底
        const knownProduct = batchMoveProductOptions.find(p => p.name === batchMoveProduct);
        if (!batchMoveProduct && batchMoveProductOptions.length > 0) {
            batchMoveProduct = batchMoveProductOptions[0].name;
        }
        // 如果默认 version 不在该 product 的 version 列表里，且 product 有版本，则用第一个版本
        if (knownProduct && (!batchMoveVersion || !knownProduct.versions.includes(batchMoveVersion))) {
            batchMoveVersion = knownProduct.versions[0] || '';
        }
        renderBatchMoveModal();
        if (batchMoveProduct && batchMoveVersion) {
            loadBatchMoveTree();
        }
    });
}

function renderBatchMoveModal() {
    const body = document.getElementById('batch-edit-modal-body');
    const productOptions = batchMoveProductOptions || [];
    const currentProduct = productOptions.find(p => p.name === batchMoveProduct);
    const versionOptions = currentProduct ? (currentProduct.versions || []) : [];
    body.innerHTML = `
        <div style="margin-bottom:12px;color:var(--t2);font-size:13px">
            已选择 <strong style="color:var(--c)">${batchSelectedIds.length}</strong> 条流水线，将调用 CRH 移动到目标位置
        </div>
        <div style="display:flex;gap:8px;margin-bottom:12px">
            <div style="flex:1">
                <label style="font-size:12px;color:var(--t2)">目标产品</label>
                <select id="batch-move-product" class="filter-input" style="width:100%" onchange="onBatchMoveProductChange()">
                    ${productOptions.map(p => `<option value="${escapeHtml(p.name)}"${p.name === batchMoveProduct ? ' selected' : ''}>${escapeHtml(p.name)}</option>`).join('')}
                </select>
            </div>
            <div style="flex:1">
                <label style="font-size:12px;color:var(--t2)">目标版本</label>
                <select id="batch-move-version" class="filter-input" style="width:100%" onchange="onBatchMoveVersionChange()">
                    ${versionOptions.map(v => `<option value="${escapeHtml(v)}"${v === batchMoveVersion ? ' selected' : ''}>${escapeHtml(v)}</option>`).join('')}
                </select>
            </div>
        </div>
        <div style="margin-bottom:8px">
            <label style="font-size:12px;color:var(--t2)">目标路径</label>
            <div id="batch-move-tree" style="max-height:340px;overflow:auto;border:1px solid var(--bd);border-radius:6px;padding:8px;background:var(--bg2)">
                <div style="color:var(--t3);font-size:13px;text-align:center;padding:24px 0">加载中...</div>
            </div>
        </div>
        <div style="margin-top:8px;font-size:13px;color:var(--t2)">
            当前选中: <span id="batch-move-selected-path" style="color:var(--c)">未选择</span>
        </div>
    `;
    document.getElementById('batch-edit-modal-title').textContent = '移动流水线路径';
    const modal = document.querySelector('#batch-edit-modal .modal-content');
    if (modal) modal.style.maxWidth = '640px';
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="openBatchEditModal()" data-kind="default" data-label="返回"></dfx-button>
        <button class="btn btn-primary" onclick="submitBatchMove()">提交</button>
    `;
}

function onBatchMoveProductChange() {
    batchMoveProduct = document.getElementById('batch-move-product').value;
    // 产品切换后，版本下拉自动联动显示该产品的版本列表，并默认选第一个版本
    const productObj = batchMoveProductOptions.find(p => p.name === batchMoveProduct);
    const versions = (productObj && productObj.versions) || [];
    const versionSelect = document.getElementById('batch-move-version');
    if (versionSelect) {
        versionSelect.innerHTML = versions.map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
        batchMoveVersion = versions[0] || '';
        versionSelect.value = batchMoveVersion;
    } else {
        batchMoveVersion = versions[0] || '';
    }
    batchMoveSelectedNode = null;
    if (batchMoveProduct && batchMoveVersion) {
        loadBatchMoveTree();
    } else {
        batchMoveTreeData = [];
        renderBatchMoveTree();
        updateBatchMoveSelectedPath();
    }
}

function onBatchMoveVersionChange() {
    batchMoveVersion = document.getElementById('batch-move-version').value;
    batchMoveSelectedNode = null;
    if (batchMoveProduct && batchMoveVersion) {
        loadBatchMoveTree();
    }
}

async function loadBatchMoveTree() {
    if (!batchMoveProduct || !batchMoveVersion) return;
    const treeEl = document.getElementById('batch-move-tree');
    if (!treeEl) return;
    treeEl.innerHTML = `<div style="color:var(--t3);font-size:13px;text-align:center;padding:24px 0">加载中...</div>`;
    try {
        const result = await api.get('/api/crh/pipeline-tree', { product: batchMoveProduct, version: batchMoveVersion });
        if (result.error) {
            treeEl.innerHTML = `<div style="color:var(--r);font-size:13px;padding:12px">加载失败: ${result.error}</div>`;
            return;
        }
        batchMoveTreeData = result.data || [];
        batchMoveSelectedNode = null;
        renderBatchMoveTree();
        updateBatchMoveSelectedPath();
    } catch (e) {
        treeEl.innerHTML = `<div style="color:var(--r);font-size:13px;padding:12px">加载失败: ${e.message}</div>`;
    }
}

function renderBatchMoveTree() {
    const treeEl = document.getElementById('batch-move-tree');
    if (!treeEl) return;
    if (!batchMoveTreeData || batchMoveTreeData.length === 0) {
        treeEl.innerHTML = `<div style="color:var(--t3);font-size:13px;text-align:center;padding:24px 0">该版本下无节点</div>`;
        return;
    }
    treeEl.innerHTML = batchMoveTreeData.map(node => renderBatchMoveTreeNode(node, '', 0)).join('');
}

function renderBatchMoveTreeNode(node, parentPath, depth) {
    const curPath = parentPath ? `${parentPath}/${node.name}` : node.name;
    const hasChild = node.child && node.child.length > 0;
    const isLeaf = node.leaf === true;
    const selected = batchMoveSelectedNode && batchMoveSelectedNode.id === node.id;
    const indent = depth * 16;
    const selStyle = selected ? 'background:var(--c-bg,rgba(64,158,255,0.15));border-left:3px solid var(--c);' : '';
    const html = `
        <div class="batch-move-node" style="display:flex;align-items:center;padding:4px 6px;cursor:pointer;border-radius:4px;${selStyle}"
             onclick="selectBatchMoveNode('${node.id}', '${escapeJs(curPath)}')">
            <span style="display:inline-block;width:16px;color:var(--t3);text-align:center;margin-left:${indent}px">
                ${hasChild ? `<span onclick="toggleBatchMoveNode(event, this)" style="cursor:pointer">▶</span>` : (isLeaf ? '•' : '')}
            </span>
            <span style="margin-left:6px;font-size:13px">${node.name}</span>
            ${isLeaf ? '<span style="margin-left:6px;font-size:11px;color:var(--t3)">(叶子)</span>' : ''}
        </div>
    `;
    let childrenHtml = '';
    if (hasChild) {
        childrenHtml = `<div class="batch-move-children" style="display:none">
            ${node.child.map(c => renderBatchMoveTreeNode(c, curPath, depth + 1)).join('')}
        </div>`;
    }
    return html + childrenHtml;
}

function toggleBatchMoveNode(event, toggleEl) {
    event.stopPropagation();
    const childrenEl = toggleEl.parentElement.parentElement.nextElementSibling;
    if (childrenEl && childrenEl.classList.contains('batch-move-children')) {
        const isHidden = childrenEl.style.display === 'none';
        childrenEl.style.display = isHidden ? 'block' : 'none';
        toggleEl.textContent = isHidden ? '▼' : '▶';
    }
}

function selectBatchMoveNode(id, path) {
    batchMoveSelectedNode = { id, path };
    renderBatchMoveTree();
    updateBatchMoveSelectedPath();
}

function updateBatchMoveSelectedPath() {
    const span = document.getElementById('batch-move-selected-path');
    if (!span) return;
    span.textContent = batchMoveSelectedNode ? batchMoveSelectedNode.path : '未选择';
}

function escapeJs(s) {
    return String(s).replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

async function submitBatchMove() {
    if (!batchMoveSelectedNode) {
        showToast('请先选择目标路径', 'error');
        return;
    }
    if (!batchMoveProduct || !batchMoveVersion) {
        showToast('请填写目标产品/版本', 'error');
        return;
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    try {
        const result = await api.post('/api/pipelines/batch-move', {
            pipeline_ids: batchSelectedIds,
            target: {
                product: batchMoveProduct,
                version: batchMoveVersion,
                path: batchMoveSelectedNode.path,
                node_id: batchMoveSelectedNode.id
            }
        });
        if (result.error) {
            showToast('批量移动失败: ' + result.error, 'error');
        } else {
            const succ = result.success?.length || 0;
            const fail = result.failed?.length || 0;
            if (fail === 0) {
                showToast(`成功移动 ${succ} 条`, 'success');
            } else {
                const failDetail = (result.failed || []).map(f => `#${f.id}: ${f.error || '未知错误'}`).join('\n');
                showToast(`成功 ${succ} 条，失败 ${fail} 条\n${failDetail}`, 'error');
                console.warn('批量移动失败明细:', result.failed);
            }
            closeBatchEditModal();
            exitBatchMode();
            loadTestSuiteSuiteData(1, true);
        }
    } catch (e) {
        showToast('批量移动失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}
// ============================================================
// 测试场景级批量配置定时任务（周期触发 + 错峰分布）
// ============================================================

let sceneTimedTasksCache = null;   // { sceneId, pipelines: [{pipeline_id, name, env_ips:[]}], sceneEnvs, envSchedules, ts }
let sceneActiveEnvIdx = -1;        // 手风琴当前展开/编辑的环境下标（单开），-1 = 全部收拢

/**
 * 把 "HH:MM:SS" 增加 addMinutes 分钟，结果对 24h 取模。
 * 用于场景级定时任务跨环境错峰：每个环境偏移固定 5 分钟，避免同一流水线跨环境 trigger_time 重复
 * （CRH /pipeline/save 要求 trigger_time 在流水线内全局唯一）。
 * @param {string} hhmmss - "HH:MM:SS"
 * @param {number} addMinutes - 增加的分钟数（可负，会被模运算归一）
 * @returns {string} "HH:MM:SS"
 */
function addMinutesToTime(hhmmss, addMinutes) {
    const parts = hhmmss.split(':').map(s => parseInt(s, 10) || 0);
    const totalSeconds = (parts[0] * 3600 + parts[1] * 60 + (parts[2] || 0) + addMinutes * 60) % (24 * 3600);
    const positive = (totalSeconds + 24 * 3600) % (24 * 3600);
    const hh = String(Math.floor(positive / 3600)).padStart(2, '0');
    const mm = String(Math.floor((positive % 3600) / 60)).padStart(2, '0');
    const ss = String(positive % 60).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
}

/** 跨环境错峰偏移量（分钟）— CRH 流水线内 trigger_time 必须唯一，多环境共用同一组 times 会被静默丢弃 */
const SCENE_TIMED_ENV_OFFSET_MINUTES = 5;

/**
 * 错峰算法：同环境内流水线在周期内均匀错开，跨环境额外偏移 5 分钟/env
 *
 * CRH /pipeline/save 强制要求 trigger_time 在流水线内全局唯一。
 * 旧设计「不同环境可以同时刻触发」会触发 CRH 唯一性校验，被静默丢弃成 id:null 孤儿
 * （后端 commit 893a913 已加前置硬校验直接拒绝）。现改为跨环境递增 5 分钟偏移。
 *
 * - pipelineInterval = cycleMinutes / pipelineCount（同环境内流水线间隔）
 * - 每个环境都从 startTime 开始，按 (pipelineIdx × pipelineInterval + envIdx × 5min) 错开
 * - 周期内每 cycleMinutes 重复一次（slotsPerCycle = 24 / cycleHours 次）
 *
 * 例：3 条流水线 × 每 6 小时（周期 360 分钟）→ 同环境内流水线间隔 120 分钟
 *   env1: P1=00:00 / 06:00 / 12:00 / 18:00，P2=02:00 / 08:00 / 14:00 / 20:00，P3=04:00 / 10:00 / 16:00 / 22:00
 *   env2: P1=00:05 / 06:05 / 12:05 / 18:05，P2=02:05 / 08:05 / 14:05 / 20:05，P3=04:05 / 10:05 / 16:05 / 22:05
 *   env3: P1=00:10 / 06:10 / 12:10 / 18:10，...
 *
 * @param {Array<{pipeline_id, name, env_ips: string[]}>} pipelines
 * @param {number} cycleHours - 周期小时数（必须能整除 24：1/2/3/4/6/8/12/24）
 * @param {string} startTime - "HH:MM:SS"
 * @returns {Object<string, Array<{trigger_time, trigger_date, ENV_VERSION, custom_tag}>>}
 */
function generateSceneTimedTasksPerEnv(pipelines, envSchedules) {
    const pipelineCount = pipelines.length;
    if (pipelineCount === 0) throw new Error('场景下没有流水线');

    // 返回该环境在某流水线上的周期触发点。
    // 多环境下同一流水线要给不同环境错峰：所有环境独立计算会产生相同的时间点序列，
    // 若不偏移就会互相冲突（同流水线 trigger_time 必须全局唯一，否则 CRH 静默丢弃/跳过）。
    // 这里给每个环境叠加一个秒级偏移 envOffset，让不同环境的时间点错开。
    function cycleSlotsForEnv(env, envOffset, cycleHours, startTime) {
        const cycleMinutes = cycleHours * 60;
        const slotsPerCycle = 24 / cycleHours;
        const pipelineInterval = cycleMinutes / pipelineCount;
        const parts = (startTime || '00:00:00').split(':').map(s => parseInt(s, 10) || 0);
        const startMinutes = (parts[0] || 0) * 60 + (parts[1] || 0);
        const startSeconds = parts[2] || 0;
        const out = [];
        pipelines.forEach((p, pipelineIdx) => {
            const pipelineStart = (startMinutes + pipelineIdx * pipelineInterval) % (24 * 60);
            for (let cycle = 0; cycle < slotsPerCycle; cycle++) {
                // 环境级秒偏移：所有环境共享同一分钟位，用秒位区分（slots 间隔为小时级，秒偏移不会跨到下一 slot）
                const t = Math.round(pipelineStart + cycle * cycleMinutes) % (24 * 60);
                const second = (startSeconds + envOffset) % 60;
                const hh = String(Math.floor(t / 60)).padStart(2, '0');
                const mm = String(t % 60).padStart(2, '0');
                const ss = String(second).padStart(2, '0');
                out.push({ pipeline_id: p.pipeline_id, trigger_time: `${hh}:${mm}:${ss}` });
            }
        });
        return out;
    }

    const result = {};
    const skipped = [];
    for (const p of pipelines) {
        const list = [];
        const envs = (p.env_ips && p.env_ips.length > 0) ? p.env_ips : [''];
        envs.forEach((env, envIdx) => {
            // 每个环境独立的 trigger_time 去重（环境间已通过秒偏移错峰，不再互相跳过）
            const seen = new Set();
            const sched = envSchedules[env] || { mode: 'cycle', cycleHours: 6, startTime: '00:00:00' };
            let slots;
            if (sched.mode === 'custom') {
                slots = [];
                for (const tt of (sched.customTasks || [])) {
                    const times = [...new Set(String(tt.trigger_time || '').split(',').map(s => s.trim()).filter(Boolean))].sort();
                    for (const time of times) {
                        // 同样按环境秒偏移错峰，避免多环境同 trigger_time 在 CRH 同流水线内冲突
                        const [h, m, sec = '0'] = String(time).split(':');
                        const second = (parseInt(sec, 10) || 0) + envIdx;
                        const shifted = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(second % 60).padStart(2, '0')}`;
                        slots.push({ pipeline_id: p.pipeline_id, trigger_time: shifted });
                    }
                }
            } else {
                slots = cycleSlotsForEnv(env, envIdx, sched.cycleHours || 6, sched.startTime || '00:00:00');
            }
            for (const s of slots) {
                if (s.pipeline_id !== p.pipeline_id) continue;  // cycleSlotsForEnv 已按流水线产出，仅保留本流水线
                if (!s.trigger_time) continue;
                if (seen.has(s.trigger_time)) {
                    skipped.push({ name: p.name, env, trigger_time: s.trigger_time, reason: '同一流水线 trigger_time 重复' });
                    continue;
                }
                seen.add(s.trigger_time);
                list.push({
                    trigger_date: [0, 1, 2, 3, 4, 5, 6],
                    trigger_time: s.trigger_time,
                    ENV_VERSION: env,
                    custom_tag: env
                });
            }
        });
        result[p.pipeline_id] = list;
    }
    return { tasksByPipeline: result, skipped };
}

/**
 * 一次性 shim：为旧调用方/预览提供一个「单 env」配置的 per-env 生成入口。
 * @returns {Object<string, Array<{trigger_time, trigger_date, ENV_VERSION, custom_tag}>>}
 */
function generateSceneTimedTasks(pipelines, cycleHours, startTime) {
    const envSchedules = { '': { mode: 'cycle', cycleHours, startTime } };
    const r = generateSceneTimedTasksPerEnv(pipelines, envSchedules);
    return r.tasksByPipeline;
}

/**
 * 打开场景级定时任务配置弹窗（环境 + 周期 一体配置）
 */
async function openSceneTimedTasksModal(sceneId) {
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) { showToast('未找到场景', 'error'); return; }
    if (!scene.pipelines || scene.pipelines.length === 0) {
        showToast('该场景下没有流水线，请先添加', 'error');
        return;
    }

    const pipelines = scene.pipelines || [];

    sceneActiveEnvIdx = -1;
    sceneTimedTasksCache = null;

    const modal = document.querySelector('#batch-edit-modal .modal-content');
    if (modal) modal.style.maxWidth = '780px';

    document.getElementById('batch-edit-modal-title').textContent = `⏰ ${scene.name} · 定时任务`;
    document.getElementById('batch-edit-modal-body').innerHTML = `
        <div style="margin-bottom:12px;padding:10px 14px;background:linear-gradient(135deg,rgba(0,212,255,0.05),rgba(79, 143, 207, 0.03));border:1px solid rgba(0,212,255,0.15);border-radius:8px;font-size:12px;color:var(--t2);line-height:1.5">
            <span style="color:var(--c);font-weight:600">策略</span> 覆盖场景下 <strong style="color:var(--c)">${pipelines.length}</strong> 条流水线的全部定时任务，每条 × 下方每个环境 = 一条定时任务
        </div>

        <div style="margin-bottom:14px;background:var(--bg);border:1px solid var(--bd);border-radius:8px;overflow:hidden">
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:var(--bg2);border-bottom:1px solid var(--bd)">
                <div style="font-size:12px;font-weight:600;color:var(--t)">🌍 场景环境（统一应用到所有流水线）</div>
                <div style="font-size:10.5px;color:var(--t2)">已填 <strong id="scene-tt-env-count" style="color:var(--c)">0</strong> 个</div>
            </div>
            <div style="padding:10px 12px">
                <textarea id="scene-tt-env-input" placeholder="198.51.100.67,198.51.100.56&#10;或一行一个，支持逗号/空格/换行分隔"
                    oninput="onSceneEnvInputChange(${sceneId})"
                    style="width:100%;height:80px;padding:8px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px;font-family:ui-monospace,'SF Mono',monospace;box-sizing:border-box;resize:vertical"></textarea>
                <div style="display:flex;justify-content:flex-end;align-items:center;margin-top:6px;font-size:11px;color:var(--t2)">
                    <span>提交时按「每条流水线 × 每个环境」展开</span>
                </div>
            </div>
        </div>

        <div style="margin-bottom:14px;background:var(--bg);border:1px solid var(--bd);border-radius:8px;overflow:hidden">
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 12px;background:var(--bg2);border-bottom:1px solid var(--bd)">
                <div style="font-size:12px;font-weight:600;color:var(--t)">🔗 Git 仓库（CRH 保存校验）</div>
                <div style="font-size:10.5px;color:var(--t2)">默认值，可修改</div>
            </div>
            <div style="padding:10px 12px;display:grid;grid-template-columns:1fr 120px;gap:8px">
                <input id="scene-tt-repo-url" value="https://git.sangfor.com/vtt/ftd/testclaw-hci.git"
                    placeholder="git 仓库 URL（必填，CRH 校验）"
                    style="padding:6px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px;font-family:ui-monospace,'SF Mono',monospace;box-sizing:border-box">
                <input id="scene-tt-repo-branch" value="master"
                    placeholder="分支"
                    style="padding:6px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px;font-family:ui-monospace,'SF Mono',monospace;box-sizing:border-box">
            </div>
            <div style="padding:0 12px 8px;font-size:10.5px;color:var(--t2);line-height:1.5">
                CRH 保存流水线时强制校验 repo_url 必须为合法 git URL。空值会报「无效的 git 链接: .git」导致定时任务无法持久化到 CRH。此值会在提交时随每条流水线一起发送。
            </div>
        </div>

        <div id="scene-tt-summary" style="margin-bottom:12px"></div>
        <div id="scene-tt-form" style="display:none"></div>
    `;
    document.getElementById('batch-edit-modal-footer').innerHTML = `
        <dfx-button onclick="closeBatchEditModal()" data-kind="default" data-label="取消"></dfx-button>
        <button class="btn btn-primary" onclick="submitSceneTimedTasks(${sceneId})" disabled>提交</button>
    `;
    document.getElementById('batch-edit-modal').classList.add('show');

    // 填入当前场景已存的环境
    const currentEnvs = (scene.env_ips || []).filter(Boolean);
    document.getElementById('scene-tt-env-input').value = currentEnvs.join('\n');
    onSceneEnvInputChange(sceneId);

    // 回填已配置的周期：拉该场景第一条流水线的现有 CRH 定时任务，推断触发周期填入下拉
    hydrateCycleFromExistingTasks(sceneId);
}

/**
 * 打开弹窗时，从现有 CRH 定时任务推断触发周期并回填到第一个环境的 cycleHours。
 *
 * 原因：周期下拉默认硬编码「每 6 小时」，用户上次实际配置成别的周期（如 4 小时）时，
 * 弹窗每次都会错误地默认成 6 小时，很迷惑。这里拉第一条流水线的现有定时任务，
 * 用 analyzeTimeRhythm 推断等间隔周期，若命中「每 N 小时」则回填到 envSchedules[第一个 env]
 * 并刷新表单摘要（若该环境恰好展开则刷新预览）。
 */
async function hydrateCycleFromExistingTasks(sceneId) {
    const crhToken = getCrhToken();
    const crhAuth = getCrhAuth();

    // 若场景里存在带 CRH 定时任务的流水线，用第一条检测到的周期回填
    const scene = testScenesData.find(s => s.id === sceneId) || sceneTimedTasksCache;
    const pipelines = scene && scene.pipelines ? scene.pipelines : [];
    for (const p of pipelines) {
        const targetId = p.pipeline_info_id || p.pipeline_id;
        if (!targetId) continue;
        try {
            const resp = await fetch(`${API_BASE}/api/pipelines/${targetId}/crh-timed-tasks`, {
                headers: { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth },
                credentials: 'include'
            });
            const data = await resp.json();
            const tasks = Array.isArray(data.timed_tasks) ? data.timed_tasks : [];
            const times = tasks
                .map(t => t && t.trigger_datetime && t.trigger_datetime.trigger_time)
                .filter(Boolean);
            const rhythm = analyzeTimeRhythm(times);
            // 命中「每 N 小时」等间隔周期才回填到 envSchedules[第一个 env]
            if (rhythm.type === 'every-n-hours' || rhythm.type === 'hourly') {
                const hours = rhythm.type === 'hourly' ? 1 : parseInt(rhythm.summary.match(/每 (\d+) 小时/)?.[1] || '6', 10);
                const cache = sceneTimedTasksCache;
                if (cache && cache.envSchedules && cache.sceneEnvs.length > 0) {
                    const firstEnv = cache.sceneEnvs[0];
                    const s = cache.envSchedules[firstEnv];
                    if (s && [1, 2, 3, 4, 6, 8, 12, 24].includes(hours)) {
                        s.cycleHours = hours;
                    }
                    // 同步给所有未修改过的 env（仍为默认 6h/00:00 的），让多 env 共享同一检测周期作为初始默认
                    for (const env of cache.sceneEnvs) {
                        const es = cache.envSchedules[env];
                        if (es && es.mode === 'cycle' && es.cycleHours === 6 && (es.startTime || '00:00:00') === '00:00:00') {
                            if ([1, 2, 3, 4, 6, 8, 12, 24].includes(hours)) es.cycleHours = hours;
                        }
                    }
                    renderSceneTimedTasksForm();
                    if (sceneActiveEnvIdx === 0) renderEnvCyclePreview(0);
                    // 同步全局 hint（如果该 env 展开了）
                    const hint = document.getElementById('cycle-hours-hint');
                    if (hint) {
                        hint.textContent = hours === 1 ? `已检测到配置：每小时触发` : `已检测到配置：每 ${hours} 小时触发`;
                    }
                }
                return;  // 只回填第一条带定时任务的流水线
            }
            // 有任务但不是等间隔周期：跳过，尝试下一条
            // 该流水线无定时任务，继续尝试下一条
        } catch (e) {
            // 单条拉取失败不阻塞，尝试下一条
            continue;
        }
    }
}

/**
 * 环境输入框变化时：实时更新计数 + 重新计算预览
 */
function onSceneEnvInputChange(sceneId) {
    const text = document.getElementById('scene-tt-env-input')?.value || '';
    const envs = parseEnvIpsInput(text);
    document.getElementById('scene-tt-env-count').textContent = envs.length;

    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) return;

    if (envs.length === 0) {
        document.getElementById('scene-tt-summary').innerHTML = `
            <div style="padding:12px;background:rgba(249,115,22,0.05);border:1px solid rgba(249,115,22,0.2);border-radius:8px;text-align:center;color:var(--o);font-size:12px">
                ⚠ 请先在上面填写至少一个环境 IP，定时任务才能知道在哪里跑
            </div>
        `;
        document.getElementById('scene-tt-form').style.display = 'none';
        document.querySelector('#batch-edit-modal-footer .btn-primary').disabled = true;
        sceneTimedTasksCache = null;
        return;
    }

    // 用场景的环境列表构造 pipelines cache（每条流水线挂同样的环境列表）
    const pipelines = scene.pipelines.map(p => ({
        pipeline_id: p.pipeline_id,
        pipeline_info_id: p.pipeline_info_id,  // pipeline_info 表的自增主键，用于 batch-edit 接口
        name: p.name,
        env_ips: envs.slice()
    }));

    // 每个环境独立的定时计划：已存在的保留原配置（编辑环境框不丢用户改动），
    // 新增环境播种默认周期，删除的环境丢掉配置。
    const prevSchedules = sceneTimedTasksCache?.envSchedules || {};
    const envSchedules = {};
    envs.forEach(env => {
        if (prevSchedules[env]) {
            envSchedules[env] = prevSchedules[env];
        } else {
            envSchedules[env] = {
                mode: 'cycle',
                cycleHours: 6,
                startTime: '00:00:00',
                customTasks: [JSON.parse(JSON.stringify(DEFAULT_TIMED_TASK))]
            };
        }
    });
    sceneActiveEnvIdx = -1;  // 环境列表变化后收拢手风琴，避免展开项错位

    sceneTimedTasksCache = { sceneId, pipelines, sceneEnvs: envs, envSchedules, ts: Date.now() };

    // 渲染汇总
    const totalTasks = pipelines.length * envs.length;
    document.getElementById('scene-tt-summary').innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;padding:8px 12px;background:var(--bg2);border:1px solid var(--bd);border-radius:6px;font-size:12px">
            <div>
                <span style="color:var(--t2)">每周期触发点</span>
                <strong style="color:var(--c);margin:0 6px;font-size:14px">${totalTasks}</strong>
                <span style="color:var(--t2);font-size:11px">= ${pipelines.length} 流水线 × ${envs.length} 环境</span>
            </div>
        </div>
    `;

    document.getElementById('scene-tt-form').style.display = 'block';
    renderSceneTimedTasksForm();
    document.querySelector('#batch-edit-modal-footer .btn-primary').disabled = false;
}

/**
 * 渲染场景级定时任务表单（模式切换 + 周期/自定义两种输入区）
 */
function renderSceneTimedTasksForm() {
    const cache = sceneTimedTasksCache;
    if (!cache) return;
    const envs = cache.sceneEnvs || [];
    const scheds = cache.envSchedules || {};

    function schedSummary(env) {
        const s = scheds[env];
        if (s.mode === 'custom') {
            let n = 0;
            for (const tt of (s.customTasks || [])) {
                n += String(tt.trigger_time || '').split(',').filter(t => t.trim()).length;
            }
            return `自定义 · ${n} 条`;
        }
        const h = s.cycleHours || 6;
        return `周期: 每${h}h @${s.startTime || '00:00:00'}`;
    }
    function isDefault(env) {
        const s = scheds[env];
        return s.mode === 'cycle' && (s.cycleHours || 6) === 6 && (s.startTime || '00:00:00') === '00:00:00';
    }

    const rows = envs.map((env, idx) => {
        const active = idx === sceneActiveEnvIdx;
        const s = scheds[env] || { mode: 'cycle', cycleHours: 6, startTime: '00:00:00', customTasks: [] };
        const dotColor = s.mode === 'custom' ? '#4f8fcf' : '#00d4ff';
        const header = `
            <div onclick="toggleSceneEnvAccordion(${idx})" style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;cursor:pointer;background:${active ? 'var(--bg2)' : 'transparent'};border-bottom:1px solid var(--bd)">
                <span style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--t);flex:1;overflow:hidden">
                    <span style="width:7px;height:7px;border-radius:50%;background:${dotColor};flex-shrink:0"></span>
                    <span style="font-family:ui-monospace,'SF Mono',monospace;overflow:hidden;text-overflow:ellipsis">${escapeHtml(env || '(默认)')}</span>
                    ${isDefault(env) ? '<span style="font-size:10px;color:var(--t2);flex-shrink:0">(默认)</span>' : ''}
                </span>
                <span style="display:flex;align-items:center;gap:8px;flex-shrink:0">
                    <span style="font-size:11px;color:var(--c)">${schedSummary(env)}</span>
                    <span style="font-size:12px;color:var(--t2)">${active ? '▾' : '▸'}</span>
                </span>
            </div>`;
        if (!active) return header;
        // 展开面板：一次只渲染这一个 env 的内容（保证 .tt-date-cb / 各 id 不串扰）
        const body = `
            <div style="padding:12px;border-bottom:1px solid var(--bd);background:var(--bg)">
                ${renderEnvModeToggle(idx, s.mode)}
                <div id="env-panel-body">${renderEnvPanelBody(idx)}</div>
            </div>`;
        return header + body;
    }).join('');

    document.getElementById('scene-tt-form').innerHTML = `
        <div style="margin-bottom:10px;padding:8px 12px;background:var(--bg2);border:1px solid var(--bd);border-radius:6px;font-size:11px;color:var(--t2);line-height:1.5">
            <span style="color:var(--c);font-weight:600">说明</span> 每个环境可单独配置自己的触发时间；未展开的环境使用<strong>默认周期（每 6h @00:00）</strong>，可逐个展开修改。
        </div>
        <div style="border:1px solid var(--bd);border-radius:8px;overflow:hidden">${rows}</div>`;
}

/** 环境手风琴单开切换 */
function toggleSceneEnvAccordion(idx) {
    sceneActiveEnvIdx = (sceneActiveEnvIdx === idx) ? -1 : idx;
    renderSceneTimedTasksForm();
    if (sceneActiveEnvIdx >= 0) {
        const s = sceneTimedTasksCache.envSchedules[sceneTimedTasksCache.sceneEnvs[sceneActiveEnvIdx]];
        if (s.mode === 'cycle') renderEnvCyclePreview(sceneActiveEnvIdx);
        else renderEnvCustomArea(sceneActiveEnvIdx);
    }
}

/** per-env 周期/自定义切换按钮 */
function renderEnvModeToggle(idx, mode) {
    return `
        <div style="display:flex;gap:4px;margin-bottom:12px;border:1px solid var(--bd);border-radius:8px;padding:4px;background:var(--bg2)">
            <button onclick="switchSceneEnvTimedMode(${idx}, 'cycle')"
                style="flex:1;padding:7px;border:none;background:${mode === 'cycle' ? 'var(--c)' : 'transparent'};color:${mode === 'cycle' ? '#fff' : 'var(--t)'};border-radius:6px;cursor:pointer;font-size:12px;font-weight:600">⏱️ 周期触发</button>
            <button onclick="switchSceneEnvTimedMode(${idx}, 'custom')"
                style="flex:1;padding:7px;border:none;background:${mode === 'custom' ? 'var(--c)' : 'transparent'};color:${mode === 'custom' ? '#fff' : 'var(--t)'};border-radius:6px;cursor:pointer;font-size:12px;font-weight:600">🛠️ 自定义</button>
        </div>`;
}

/**
 * 渲染激活环境的周期/自定义面板体。
 * 自定义区间：把 batchTimedTasks 临时换成本环境的 customTasks，复用既有编辑链路后换回。
 */
function renderEnvPanelBody(idx) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    const s = sceneTimedTasksCache.envSchedules[env];
    if (s.mode === 'cycle') return renderEnvCycleArea(idx);
    return renderEnvCustomArea(idx);
}

/** per-env 周期区（复用既有 cycle-preview / cycle-hours id，因单开只命中一个环境） */
function renderEnvCycleArea(idx) {
    return renderCycleGenerateArea();
}

/** per-env 自定义区
 * 把 batchTimedTasks 直接指向该环境的 customTasks（同引用），mutate 即写回；
 * 卡片按钮调用的全局 removeTimedTask/syncTimedTasksFromUI 等因此自动落到该 env。
 * 单开手风琴保证 #batch-tt-list / .tt-date-cb 只命中此 env。
 */
function renderEnvCustomArea(idx) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    const s = sceneTimedTasksCache.envSchedules[env];
    if (!s.customTasks || s.customTasks.length === 0) {
        s.customTasks = [JSON.parse(JSON.stringify(DEFAULT_TIMED_TASK))];
    }
    batchTimedTasks = s.customTasks;   // 同引用，后续 mutate 自动落回 s.customTasks
    const html = `
        <div style="margin-bottom:8px;padding:6px 10px;background:rgba(79, 143, 207, 0.05);border:1px solid rgba(79, 143, 207, 0.15);border-radius:6px;font-size:11px;color:var(--t2);line-height:1.5">
            为环境 <strong style="color:#4f8fcf;font-family:ui-monospace,'SF Mono',monospace">${escapeHtml(env || '(默认)')}</strong> 配置触发时间。一键生成 / 添加 / 删除 操作只影响此环境。
        </div>
        ${renderQuickGenerateArea()}
        <div id="batch-tt-list"></div>
        <button class="btn btn-secondary" onclick="addEnvTimedTask(${idx})" style="width:100%;margin-top:8px;padding:8px;font-size:12px">+ 添加定时任务</button>`;
    // 渲染完后立刻画列表 + 隐藏通用 env 输入（per-env env 固定）
    setTimeout(() => {
        const envRow = document.querySelector('#quick-generate-area > div:nth-child(2) > div:nth-child(1)');
        if (envRow) envRow.style.display = 'none';
        const qgBtn = document.getElementById('qg-btn');
        if (qgBtn) qgBtn.onclick = () => onEnvQuickGenerate(idx);
        const envInput = document.getElementById('qg-envs');
        if (envInput) envInput.value = env;  // 供 updateQuickGenCount 计算
        renderTimedTasksList();
        updateQuickGenCount();
    }, 0);
    return html;
}

/** per-env 一键生成：env 固定为该环境，times 展开追加 customTasks，跳过 trigger_time 冲突 */
function onEnvQuickGenerate(idx) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    const s = sceneTimedTasksCache.envSchedules[env];
    const timesInput = document.getElementById('qg-times')?.value.trim() || '';
    const times = timesInput.split(/[,，\s]+/).map(t => t.trim()).filter(Boolean);
    if (times.length === 0) { showToast('请填写触发时间', 'error'); return; }
    const dateCbs = document.querySelectorAll('.qg-date-cb:checked');
    const triggerDate = Array.from(dateCbs).map(cb => parseInt(cb.dataset.day));
    if (triggerDate.length === 0) { showToast('请至少选择一天', 'error'); return; }
    const formattedTimes = times.map(t => {
        let parts = t.split(':');
        if (parts.length === 2) parts.push('00');
        parts = parts.map(p => p.padStart(2, '0'));
        return parts.join(':');
    });
    for (const ft of formattedTimes) {
        if (!/^\d{2}:\d{2}:\d{2}$/.test(ft)) { showToast(`触发时间 "${ft}" 格式错误，应为 HH:MM 或 HH:MM:SS`, 'error'); return; }
    }
    const newTasks = formattedTimes.map(ft => ({
        repo_url: DEFAULT_TIMED_TASK.repo_url,
        branch: DEFAULT_TIMED_TASK.branch,
        trigger_time: ft,
        trigger_date: [...triggerDate],
        variables: [{ name: 'ENV_VERSION', value: env }, { name: 'custom_tag', value: env }],
        tag: env, is_active: true
    }));
    // 与已有 customTasks 冲突跳过（先到先得）。customTasks 里每行的 trigger_time 可能是 "19:00:00,20:00:00" 多时间合并，需拆开比对
    const existingTimes = new Set();
    for (const t of (s.customTasks || [])) {
        for (const time of String(t.trigger_time || '').split(',').map(x => x.trim()).filter(Boolean)) {
            existingTimes.add(time);
        }
    }
    const accepted = [], conflicts = [];
    for (const t of newTasks) {
        if (existingTimes.has(t.trigger_time)) conflicts.push(t.trigger_time);
        else { accepted.push(t); existingTimes.add(t.trigger_time); }
    }
    if (accepted.length === 0) {
        showToast(`所有 ${conflicts.length} 条均与现有 trigger_time 冲突，已全部跳过：${conflicts.join('、')}`, 'error');
        return;
    }
    s.customTasks = groupTimedTasks([...(s.customTasks || []), ...accepted]);
    batchTimedTasks = s.customTasks;  // 保持引用一致
    renderTimedTasksList();
    const totalCount = s.customTasks.length;
    document.getElementById('qg-count-hint').textContent = `已追加 ${accepted.length} 条，共 ${totalCount} 条（环境 ${env}）`;
    if (conflicts.length > 0) {
        showToast(`追加 ${accepted.length} 条（共 ${totalCount}），跳过 ${conflicts.length} 条冲突：${conflicts.join('、')}`, 'info');
    } else {
        showToast(`已为环境 ${env} 追加 ${accepted.length} 条定时任务（共 ${totalCount}）`, 'success');
    }
}

/** per-env 添加定时任务：复用 addTimedTask 后保持引用写回 */
function addEnvTimedTask(idx) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    const s = sceneTimedTasksCache.envSchedules[env];
    batchTimedTasks = s.customTasks;
    addTimedTask();
    s.customTasks = batchTimedTasks;
}

/** 切换某环境的模式 */
function switchSceneEnvTimedMode(idx, mode) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    const s = sceneTimedTasksCache.envSchedules[env];
    s.mode = mode;
    renderSceneTimedTasksForm();
    if (mode === 'cycle') renderEnvCyclePreview(idx);
}

/** 周期输入变化：写回该环境配置并重算预览 */
function onEnvCycleHoursChange(idx) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    sceneTimedTasksCache.envSchedules[env].cycleHours = parseInt(document.getElementById('cycle-hours')?.value || '6', 10);
    syncEnvScheduleToUI(idx);
    renderSceneTimedTasksForm();  // 更新收拢行摘要
    renderEnvCyclePreview(idx);
}
function onEnvCycleStartTimeChange(idx) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    sceneTimedTasksCache.envSchedules[env].startTime = (document.getElementById('cycle-start-time')?.value || '00:00:00').trim();
    syncEnvScheduleToUI(idx);
    renderSceneTimedTasksForm();
    renderEnvCyclePreview(idx);
}
/** 从 DOM 同步该环境 cycle 字段（进入预览前多次调用保证一致） */
function syncEnvScheduleToUI(idx) {
    const env = sceneTimedTasksCache.sceneEnvs[idx];
    const s = sceneTimedTasksCache.envSchedules[env];
    const h = document.getElementById('cycle-hours');
    const st = document.getElementById('cycle-start-time');
    if (h && st) {
        s.cycleHours = parseInt(h.value || '6', 10);
        s.startTime = (st.value || '00:00:00').trim();
    }
}

/**
 * 渲染单个环境的周期预览（24h 轨道 + 流水线列表）。
 * 复用 generateSceneTimedTasks 的错峰数学，但只算该环境。
 */
function renderEnvCyclePreview(idx) {
    const container = document.getElementById('cycle-preview');
    if (!container) return;
    const cache = sceneTimedTasksCache;
    const env = cache.sceneEnvs[idx];
    const s = cache.envSchedules[env];
    const cycleHours = s.cycleHours || 6;
    const startTime = (s.startTime || '00:00:00');
    if (!/^\d{1,2}:\d{2}(:\d{2})?$/.test(startTime)) {
        container.innerHTML = `<div style="color:var(--r);font-size:12px;padding:6px 0">起始时间格式应为 HH:MM 或 HH:MM:SS</div>`;
        return;
    }
    try {
        const normalizedTime = startTime.split(':').length === 2 ? `${startTime}:00` : startTime;
        // 只看该环境：把每条流水线的 env_ips 过滤成仅此环境
        const pipelines = cache.pipelines.map(p => ({ ...p, env_ips: [env] }));
        const r = generateSceneTimedTasksPerEnv(pipelines, { [env]: s });
        const tasksByPipeline = r.tasksByPipeline;
        const totalTasks = Object.values(tasksByPipeline).reduce((sum, ts) => sum + ts.length, 0);
        const pipelineCount = pipelines.length;
        const cycleMinutes = cycleHours * 60;
        const pipelineInterval = cycleMinutes / Math.max(1, pipelineCount);

        let html = `
            <div style="display:flex;align-items:center;gap:14px;padding:8px 12px;background:linear-gradient(135deg,rgba(0,212,255,0.06),rgba(79, 143, 207, 0.04));border:1px solid rgba(0,212,255,0.2);border-radius:8px;margin-bottom:10px;flex-wrap:wrap">
                <div>
                    <div style="font-size:10px;color:var(--t2);letter-spacing:0.05em;text-transform:uppercase;margin-bottom:1px">本环境触发点</div>
                    <div style="font-size:20px;font-weight:800;color:var(--c);font-variant-numeric:tabular-nums;line-height:1">${totalTasks}</div>
                </div>
                <div style="width:1px;height:30px;background:var(--bd)"></div>
                <div>
                    <div style="font-size:10px;color:var(--t2);letter-spacing:0.05em;text-transform:uppercase;margin-bottom:1px">流水线间隔</div>
                    <div style="font-size:14px;font-weight:700;color:var(--t);font-variant-numeric:tabular-nums;line-height:1">${pipelineInterval.toFixed(1)} <span style="font-size:10px;font-weight:500;color:var(--t2)">分钟</span></div>
                </div>
                <div style="width:1px;height:30px;background:var(--bd)"></div>
                <div>
                    <div style="font-size:10px;color:var(--t2);letter-spacing:0.05em;text-transform:uppercase;margin-bottom:1px">触发密度</div>
                    <div style="font-size:14px;font-weight:700;color:var(--t);font-variant-numeric:tabular-nums;line-height:1">~${pipelineInterval > 0 ? Math.round(60 / pipelineInterval) : 0}<span style="font-size:10px;font-weight:500;color:var(--t2)"> / 小时</span></div>
                </div>
            </div>
            <div style="margin-bottom:12px">
                <div style="font-size:10.5px;color:var(--t2);letter-spacing:0.04em;text-transform:uppercase;margin-bottom:6px">24 小时分布轨道</div>
                <div style="position:relative;height:34px;background:var(--bg2);border-radius:6px;overflow:hidden">
                    <div style="position:absolute;top:0;left:0;width:100%;height:100%;display:flex;pointer-events:none">
                        <div style="flex:1;border-right:1px dashed var(--bd)"></div>
                        <div style="flex:1;border-right:1px dashed var(--bd)"></div>
                        <div style="flex:1;border-right:1px dashed var(--bd)"></div>
                        <div style="flex:1"></div>
                    </div>
                    ${(() => {
                        let dots = '';
                        for (const p of pipelines) {
                            const tasks = tasksByPipeline[p.pipeline_id] || [];
                            for (const t of tasks) {
                                const [h, m] = t.trigger_time.split(':').map(Number);
                                const leftPct = ((h * 60 + m) / (24 * 60)) * 100;
                                dots += `<div title="${escapeHtml(p.name)} · ${t.trigger_time}" style="position:absolute;top:50%;left:${leftPct}%;transform:translate(-50%,-50%);width:7px;height:7px;border-radius:50%;background:#00d4ff;box-shadow:0 0 6px #00d4ff88"></div>`;
                            }
                        }
                        return dots;
                    })()}
                </div>
                <div style="display:flex;justify-content:space-between;font-size:9px;color:var(--t2);margin-top:3px;font-variant-numeric:tabular-nums">
                    <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span>
                </div>
            </div>`;
        container.innerHTML = html;
    } catch (e) {
        container.innerHTML = `<div style="color:var(--r);font-size:12px;padding:6px 0">${e.message}</div>`;
    }
}

/**
 * 渲染周期触发输入区
 */
function renderCycleGenerateArea() {
    return `
    <div style="background:var(--bg2);border:1px solid var(--bd);border-radius:8px;padding:12px;margin-bottom:12px">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
            <div style="font-size:13px;font-weight:600;color:var(--t)">周期触发设置</div>
            <div style="font-size:10.5px;color:var(--t2);letter-spacing:0.02em">环境自动取流水线已配的 env_ips</div>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px">
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">触发频率</label>
                <select id="cycle-hours" onchange="onEnvCycleHoursChange(sceneActiveEnvIdx)" style="width:100%;padding:5px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box">
                    <option value="24">每天 1 次</option>
                    <option value="12">每 12 小时</option>
                    <option value="8">每 8 小时</option>
                    <option value="6">每 6 小时</option>
                    <option value="4">每 4 小时</option>
                    <option value="3">每 3 小时</option>
                    <option value="2">每 2 小时</option>
                    <option value="1">每 1 小时</option>
                </select>
                <div style="font-size:10px;color:var(--t2);margin-top:3px" id="cycle-hours-hint"></div>
            </div>
            <div>
                <label style="display:block;color:var(--t2);font-size:11px;margin-bottom:3px">起始时间 (HH:MM:SS)</label>
                <input type="text" id="cycle-start-time" value="00:00:00" placeholder="00:00:00" oninput="onEnvCycleStartTimeChange(sceneActiveEnvIdx)"
                    style="width:100%;padding:5px 8px;background:var(--bg);border:1px solid var(--bd);border-radius:4px;color:var(--t);font-size:12px;box-sizing:border-box;font-family:ui-monospace,'SF Mono',monospace">
            </div>
        </div>
        <div style="font-size:11px;color:var(--t2);padding:6px 10px;background:var(--bg);border-radius:6px;line-height:1.5;border-left:2px solid var(--c)">
            <strong style="color:var(--c)">说明</strong> 提交时按场景下每条流水线的 <code style="background:var(--bg2);padding:1px 4px;border-radius:3px">env_ips</code> 自动展开：每条流水线 × 每个已配环境 = 一条定时任务，环境 IP 通过 <code style="background:var(--bg2);padding:1px 4px;border-radius:3px">ENV_VERSION</code> 变量区分。无需在此处输入环境。
        </div>
        <div id="cycle-preview" style="margin-top:10px"></div>
    </div>`;
}

/**
 * 提交场景级定时任务配置
 */
async function submitSceneTimedTasks(sceneId) {
    if (!sceneTimedTasksCache) { showToast('环境配置未加载', 'error'); return; }
    // 卡片输入框没有 oninput，DOM→对象的唯一通道是 syncTimedTasksFromUI。
    // 不先同步的话，用户在卡片里改的时间/星期/仓库/分支/变量会被丢弃，按旧值下发（界面看不出差别）。
    syncTimedTasksFromUI();
    const scene = testScenesData.find(s => s.id === sceneId);
    if (!scene) { showToast('未找到场景', 'error'); return; }

    const crhToken = getCrhToken();
    const crhAuth = getCrhAuth();
    if (!crhToken || !crhAuth) {
        showToast('修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
        return;
    }

    // 先保存环境到场景（持久化），再提交定时任务
    try {
        const envsStr = sceneTimedTasksCache.sceneEnvs.join(',');
        const saveResult = await api.patch(`/api/test-scenes/${sceneId}/env-ips`, { env_ips: envsStr });
        if (saveResult.error) {
            showToast('环境保存失败: ' + saveResult.error, 'error');
            return;
        }
        if (scene) scene.env_ips = sceneTimedTasksCache.sceneEnvs.slice();
    } catch (e) {
        showToast('环境保存失败: ' + e.message, 'error');
        return;
    }

    // 生成各流水线的 timed_tasks（per-env schedules）
    let tasksByPipeline;
    let skipped = [];
    try {
        const r = generateSceneTimedTasksPerEnv(sceneTimedTasksCache.pipelines, sceneTimedTasksCache.envSchedules);
        tasksByPipeline = r.tasksByPipeline;
        skipped = r.skipped || [];
    } catch (e) {
        showToast('生成定时任务失败: ' + e.message, 'error');
        return;
    }

    // 校验：自定义模式下逐 env 检查 trigger_time / trigger_date 格式
    for (const env of sceneTimedTasksCache.sceneEnvs) {
        const s = sceneTimedTasksCache.envSchedules[env];
        if (s.mode !== 'custom') continue;
        for (let i = 0; i < (s.customTasks || []).length; i++) {
            const t = s.customTasks[i];
            if (!t.trigger_time) { showToast(`环境 ${env}: #${i+1}: 触发时间不能为空`, 'error'); return; }
            const times = String(t.trigger_time).split(',').map(x => x.trim()).filter(Boolean);
            for (const time of times) {
                if (!/^\d{2}:\d{2}:\d{2}$/.test(time)) { showToast(`环境 ${env}: #${i+1}: 触发时间 "${time}" 格式错误`, 'error'); return; }
            }
            if (t.trigger_date.length === 0) { showToast(`环境 ${env}: #${i+1}: 请至少选择一天`, 'error'); return; }
        }
    }

    if (skipped.length > 0) {
        const detail = skipped.slice(0, 5).map(s => `${s.env}@${s.trigger_time}`).join('、');
        showToast(`跳过 ${skipped.length} 条跨环境冲突（同流水线 trigger_time 重复，先到先得）: ${detail}${skipped.length > 5 ? '...' : ''}`, 'info');
    }

    const btn = document.querySelector('#batch-edit-modal-footer .btn-primary');
    btn.disabled = true;
    btn.textContent = '提交中...';

    const startedAt = Date.now();
    let succ = 0, fail = 0;
    const failedList = [];

    // 取用户填的 git 仓库配置（CRH 保存校验需要）
    const repoUrl = (document.getElementById('scene-tt-repo-url')?.value || '').trim();
    const repoBranch = (document.getElementById('scene-tt-repo-branch')?.value || '').trim();

    // 单条流水线带超时的 fetch
    const fetchWithTimeout = (url, opts, timeoutMs = 30000) =>
        Promise.race([
            fetch(url, opts).then(r => r.json()),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error(`请求超时(${timeoutMs/1000}s)`)), timeoutMs)
            )
        ]);

    // 构造成可 CRH 的 timed_task 格式（后端 syncTimedTasksToCrh 内部按 editConfig.oldTasks 做 id 映射，
    // 分 PUT 更新 / DELETE 删除 / POST 新增，无需前端预先拉现有 id）
    // 顶层 `tag` 字段是"定时任务标签"，用来与其他定时任务区分，应与环境 IP 一致
    // （与流水线编辑弹窗 submitBatchTimedTasks 的 tag 含义不同：那是流水线维度的标签，
    // 场景定时任务是流水线×环境展开，每条 task 对应一个环境，所以 tag = 环境 IP）
    const toCrhTask = (t) => {
        const envVer = t.ENV_VERSION || '';
        return {
            branch: repoBranch || 'master',
            tag: t.custom_tag || envVer,
            repo_url: repoUrl || 'https://git.sangfor.com/vtt/ftd/testclaw-hci.git',
            is_active: true,
            trigger_datetime_type: 'week',
            trigger_datetime: {
                trigger_date: t.trigger_date,
                trigger_time: t.trigger_time
            },
            variables: envVer ? [
                { name: 'ENV_VERSION', value: envVer },
                { name: 'custom_tag', value: t.custom_tag || envVer }
            ] : []
        };
    };

    // 一次性提交：收集每条流水线的 timed_tasks，后端有界并发同步到 CRH 后返回单条结果
    const items = [];
    for (const p of sceneTimedTasksCache.pipelines) {
        // 防御：pipeline_info_id 必须存在，否则后端用 null 查流水线而报"流水线不存在"
        if (!p.pipeline_info_id) {
            fail++;
            failedList.push({ name: p.name, error: '缺少 pipeline_info_id，无法定位流水线（接口可能未返回该字段）' });
            continue;
        }
        const ttList = tasksByPipeline[p.pipeline_id] || [];
        if (ttList.length === 0) continue;
        items.push({ pipeline_info_id: p.pipeline_info_id, name: p.name, timed_tasks: ttList.map(toCrhTask) });
    }

    btn.textContent = `提交中... 0/${items.length}`;

    try {
        const result = await fetchWithTimeout(`${API_BASE}/api/test-scenes/timed-tasks/batch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-crh-token': crhToken, 'x-crh-auth': crhAuth },
            credentials: 'include',
            body: JSON.stringify({ items, repo_url: repoUrl, repo_branch: repoBranch })
        }, 120000);

        const rResults = result && result.results;
        if (result.error || !rResults) {
            throw new Error(result.error || '接口返回异常');
        }
        const okList = rResults.success || [];
        const failList = rResults.failed || [];
        succ = okList.length;
        fail = failList.length;
        for (const f of failList) {
            failedList.push({ name: f.name || '', error: f.error || '未知错误' });
        }

        if (fail > 0) {
            const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
            // 列出每条失败流水线的 name + error，让用户看清根因
            const lines = failedList.map(f => `• ${f.name || '(无名)'}: ${f.error || '未知错误'}`);
            const fullDetail = `成功 ${succ} 条，失败 ${fail} 条（耗时 ${elapsed}s）\n${lines.join('\n')}`;
            showToast(fullDetail, 'error');
        } else {
            const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
            showToast(`场景定时任务配置完成：成功 ${succ} 条流水线（耗时 ${elapsed}s）`, 'success');
            closeBatchEditModal();
            loadTestSuiteSuiteData(1, true);
        }
    } catch (e) {
        showToast('场景定时任务配置失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}
