/**
 * 测试计划页面模块
 * 版本DFX测试计划 — 年度排期表格（6月~12月）
 * 数据来源：后端 API /api/test-plan/list（持久化）
 */

// ===== 全局状态 =====
const TP_BASE_TYPES = ['可靠性', '性能', '稳定性', '大集群', 'POC'];  // 测试类型基础列表（与 API 合并去重）

function tpMergeTypes(apiTypes) {
    return Array.from(new Set([...TP_BASE_TYPES, ...(apiTypes || [])]));
}

let tpDfxCheckedMonths = new Set();
let tpCollapsedMonths = new Set();
let tpFilterVersions = new Set();  // 版本多选
let tpFilterTypes = new Set();     // 测试类型多选
let tpRowsCache = [];        // 后端拉取的行数据
let tpOptionsCache = { versions: [], types: [] };
let tpEditingCell = null;    // 正在编辑的单元格上下文 { rowId, month, weekSeq, versionLock, placeholder, cards: [] }
let tpDfxPlanYear = 2026;  // DFX 当前选中的计划年份

// 列宽拖拽中的活动 handlers（暴露到 module 作用域，便于 destroy 时清理）
// 形如 { onMove, onUp, resizer, tooltip, bodyCursorSaved: true }；拖拽结束或 destroy 时置回 null
let _tpActiveDrag = null;
let tpDfxVisibleMonths = new Set([6, 7, 8, 9, 10, 11, 12]);  // DFX 当前年份的展示月份集合
let tpDfxPlanNotEmpty = false;  // DFX "计划非空"勾选开关：true=隐藏月度计划为空的记录，默认未勾选

// Personal sheet 独立的状态
let tpPpCheckedMonths = new Set();
let tpPpPlanYear = 2026;
let tpPpVisibleMonths = new Set([6, 7, 8, 9, 10, 11, 12]);

// Weekly sheet 独立的状态
let tpWpPlanYear = 2026;       // 当前选中年
let tpWpPlanMonth = new Date().getMonth() + 1;  // 当前选中月 1~12
let tpWpWeeksCache = [];       // 该月所有周列表 [{weekStart, weekEnd, label}]
let tpWpWeekStart = '';        // 当前选中周的 weekStart (YYYY-MM-DD)
let tpWpRowsCache = [];        // 该周所有人员数据
let tpWpPersonnel = [];        // 人员列表（与 personal sheet 共用配置）
let tpWpSeverities = ['P1', 'P2', 'P3', 'P4'];
let tpWpDepartments = ['VT', 'VN', 'VS', 'LMT', 'SCP', '云中台', '其他'];
let tpWpDayNames = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
let tpWpEditingCell = null;     // { rowId, dayOfWeek, versionLock, dayPlan }
let tpWpEditingWeekPlan = null; // { rowId, versionLock, weekPlanContent }
let tpWpEditingIssue = null;    // { rowId, dayOfWeek, issue: {...}|null }
let tpWpSelectedPersonnel = null; // Set<string>，当前选中显示的人员 person_code 集合；null=未初始化（首次进入默认全选）
const TP_WP_PERSONNEL_STORAGE_KEY = 'tp-weekly-selected-personnel';

// ===== Sheet 切换状态 =====
// 'dfx' = 版本DFX测试计划；'personal' = 个人月度计划；'weekly' = 周计划
let tpCurrentSheet = 'dfx';
let tpPersonalRowsCache = [];        // 个人计划后端行数据
let tpPersonalPersonnel = [];         // 16 人列表
let tpPersonalSelectedPersonnel = null; // Set<string>，当前选中显示的人员 person_code 集合；null=未初始化
const TP_PERSONAL_PERSONNEL_STORAGE_KEY = 'tp-personal-selected-personnel';
let tpPersonalContentTemplate = '';  // 月度计划模板
let tpPersonalEditing = null;        // { rowId, month, versionLock, okrContent }

// 当前 sheet 的状态 getter（避免 DFX 和 Personal 状态联动）
function tpCurPlanYear() { return tpCurrentSheet === 'personal' ? tpPpPlanYear : tpDfxPlanYear; }
function tpCurCheckedMonths() { return tpCurrentSheet === 'personal' ? tpPpCheckedMonths : tpDfxCheckedMonths; }
function tpCurVisibleMonths() { return tpCurrentSheet === 'personal' ? tpPpVisibleMonths : tpDfxVisibleMonths; }

async function initTestPlanPage() {
    const container = document.getElementById('test-plan-content');
    if (!container) return;

    const updateTimeEl = document.getElementById('test-plan-update-time');
    if (updateTimeEl) updateTimeEl.textContent = new Date().toLocaleString('zh-CN');

    // 从 URL hash 解析 sheet 参数（支持直连 ?sheet=personal / ?sheet=weekly）
    const sheetParam = new URLSearchParams(location.hash.split('?')[1] || '').get('sheet');
    if (sheetParam === 'personal') {
        tpCurrentSheet = 'personal';
    } else if (sheetParam === 'weekly') {
        tpCurrentSheet = 'weekly';
    } else if (sheetParam === 'grid') {
        tpCurrentSheet = 'grid';
    } else {
        tpCurrentSheet = 'dfx';
    }
    tpUpdateSheetTabUI();

    if (tpCurrentSheet === 'grid') {
        // 整体表格由 Vue 组件 dfx-test-plan-grid 负责加载与保存，不走旧三表的接口
        container.innerHTML = renderTestPlanHTML();
        // 提前返回时仍保留「点击空白关闭下拉」监听，避免从 grid 切到 DFX 后下拉不关闭
        document.addEventListener('click', handleTPOutsideClick);
        return;
    }

    container.innerHTML = `<div class="tp-loading" style="padding:40px;text-align:center;color:var(--t2)">加载中...</div>`;

    try {
        if (tpCurrentSheet === 'weekly') {
            await tpWpLoadPersonnel();
            await tpWpLoadWeeks(tpWpPlanYear, tpWpPlanMonth);
            await tpWpLoadRows();
        } else {
            const configMonths = await tpLoadYearConfig(tpCurPlanYear());
            if (tpCurrentSheet === 'personal') { tpPpVisibleMonths = new Set(configMonths); }
            else { tpDfxVisibleMonths = new Set(configMonths); }
            if (tpCurrentSheet === 'personal') {
                await tpLoadPersonalPersonnel();
                await tpLoadPersonalRows();
            } else {
                await tpLoadOptions();
                await tpLoadRows();
            }
        }
    } catch (e) {
        container.innerHTML = `<div class="tp-loading" style="padding:40px;text-align:center;color:#cf1322">加载失败: ${e.message}</div>`;
        return;
    }

    container.innerHTML = renderTestPlanHTML();

    // 绑定筛选栏的 onchange/oninput 事件并回填筛选态
    rebindTestPlanFilters();

    if (tpCurrentSheet === 'dfx') {
        // 单元格编辑入口改为模态框：onclick 由 inline HTML attribute 触发 tpOpenCellEditor
        const tbody = document.getElementById('tp-tbody');
        if (!tbody) return;

        Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(String).forEach(m => {
            const firstTd = tbody.querySelector(`td[data-month="${m}"].month-plan`);
            if (firstTd) firstTd.classList.add('month-plan');
        });

        // 应用 localStorage 中保存的列宽到 th/td（覆盖默认 400/200）
        document.querySelectorAll('th.month-plan-header, td.month-plan').forEach(el => {
            const m = el.dataset.month;
            const w = tpGetColWidth(m, 0, 400);
            el.style.width = w + 'px';
            el.style.maxWidth = w + 'px';
            el.style.minWidth = w + 'px';
        });
        document.querySelectorAll('th.week-header:not(.month-plan-header), tbody td[data-week]:not(.month-plan):not([data-week="0"])').forEach(el => {
            const m = el.dataset.month;
            const wIdx = el.dataset.week;
            if (!m || wIdx === undefined) return;
            const w = tpGetColWidth(m, parseInt(wIdx), 200);
            el.style.width = w + 'px';
            el.style.maxWidth = w + 'px';
            el.style.minWidth = w + 'px';
        });

        // 应用初始筛选（默认聚焦当前月）
        tpFocusCurrentMonth();
        applyTPFilters();

        // 初始化列宽拖拽
        tpInitColResize();
    } else if (tpCurrentSheet === 'personal') {
        // Personal sheet：聚焦当前月 + 应用过滤
        tpFocusCurrentMonth();
        applyTPFilters();
    }
    // weekly sheet：渲染时已带数据，无需额外初始化

    // 绑定页面外点击关闭下拉框
    document.addEventListener('click', handleTPOutsideClick);
}

function destroyTestPlanPage() {
    document.removeEventListener('click', handleTPOutsideClick);
    // 清理可能残留的列宽拖拽监听器（用户在拖拽中切页时 mouseup 不会触发）
    if (_tpActiveDrag) {
        document.removeEventListener('mousemove', _tpActiveDrag.onMove);
        document.removeEventListener('mouseup', _tpActiveDrag.onUp);
        if (_tpActiveDrag.onKey) document.removeEventListener('keydown', _tpActiveDrag.onKey);
        try { _tpActiveDrag.resizer?.classList.remove('dragging'); } catch (_) {}
        try {
            if (_tpActiveDrag.tooltip?.parentNode) _tpActiveDrag.tooltip.parentNode.removeChild(_tpActiveDrag.tooltip);
        } catch (_) {}
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        _tpActiveDrag = null;
    }
    tpEditingCell = null;
    tpEditingStrategy = null;
    tpPersonalEditing = null;
    tpWpEditingCell = null;
    tpWpEditingWeekPlan = null;
    tpWpEditingIssue = null;
}

/** 切换 sheet，重新渲染当前页 */
async function tpSwitchSheet(sheet) {
    if (sheet === tpCurrentSheet) return;
    // 整体表格有未保存修改时，切页签会销毁组件，先确认
    if (tpCurrentSheet === 'grid' && window.__tpGridDirty) {
        if (!window.confirm('整体表格有未保存的修改，切换页签后将丢失，是否继续？')) return;
    }
    tpCurrentSheet = sheet;
    tpUpdateSheetTabUI();

    // 更新 URL hash 中的 sheet 参数（保留 hash 路由）
    const hashBase = location.hash.replace(/^#\//,'#').split('?')[0];
    const newHash = sheet === 'dfx' ? hashBase : `${hashBase}?sheet=${sheet}`;
    if (location.hash !== newHash) window.ConsoleRouter.replaceTab(newHash);

    const container = document.getElementById('test-plan-content');
    if (!container) return;
    if (sheet === 'grid') {
        container.innerHTML = renderTestPlanHTML();
        return;
    }
    container.innerHTML = `<div class="tp-loading" style="padding:40px;text-align:center;color:var(--t2)">加载中...</div>`;

    try {
        if (sheet === 'weekly') {
            await tpWpLoadPersonnel();
            await tpWpLoadWeeks(tpWpPlanYear, tpWpPlanMonth);
            await tpWpLoadRows();
        } else if (sheet === 'personal') {
            await tpLoadPersonalPersonnel();
            await tpLoadPersonalRows();
        } else {
            await tpLoadOptions();
            await tpLoadRows();
        }
    } catch (e) {
        container.innerHTML = `<div class="tp-loading" style="padding:40px;text-align:center;color:#cf1322">加载失败: ${e.message}</div>`;
        return;
    }

    container.innerHTML = renderTestPlanHTML();
    rebindTestPlanFilters();
    if (sheet === 'dfx') {
        tpFocusCurrentMonth();
        applyTPFilters();
        tpInitColResize();
    } else if (sheet === 'personal') {
        // Personal sheet 也聚焦当前月 + 应用过滤
        tpFocusCurrentMonth();
        applyTPFilters();
    }
}

/** 更新 sheet tab UI（active 标记） */
function tpUpdateSheetTabUI() {
    document.querySelectorAll('#page-test-plan .tp-toolbar-left [data-sheet]').forEach(button => {
        const selected = button.dataset.sheet === tpCurrentSheet;
        button.classList.toggle('btn-primary', selected);
        button.setAttribute('aria-pressed', String(selected));
    });
    const titleEl = document.getElementById('tp-page-title');
    if (titleEl) {
        if (tpCurrentSheet === 'personal') {
            titleEl.textContent = `个人月度计划 ${tpCurPlanYear()}`;
        } else if (tpCurrentSheet === 'weekly') {
            const w = tpWpWeeksCache.find(w => w.weekStart === tpWpWeekStart);
            const label = w ? w.label : '';
            titleEl.textContent = `周计划 ${tpWpPlanYear}年${tpWpPlanMonth}月 ${label}`;
        } else {
            titleEl.textContent = '版本DFX测试计划';
        }
    }
}

/** 刷新当前 sheet 数据（不重置筛选/偏好） */
async function tpRefreshCurrentSheet() {
    const container = document.getElementById('test-plan-content');
    if (!container) return;
    if (tpCurrentSheet === 'grid') {
        // 整体表格组件自己监听事件并重新加载，避免把 Vue 挂载点整块替换掉
        window.dispatchEvent(new CustomEvent('test-plan-grid-refresh'));
        return;
    }
    container.innerHTML = `<div class="tp-loading" style="padding:40px;text-align:center;color:var(--t2)">刷新中...</div>`;
    try {
        if (tpCurrentSheet === 'weekly') {
            await tpWpLoadWeeks(tpWpPlanYear, tpWpPlanMonth);
            await tpWpLoadRows();
        } else if (tpCurrentSheet === 'personal') {
            await tpLoadPersonalRows();
        } else {
            await tpLoadOptions();
            await tpLoadRows();
        }
    } catch (e) {
        container.innerHTML = `<div class="tp-loading" style="padding:40px;text-align:center;color:#cf1322">刷新失败: ${e.message}</div>`;
        return;
    }
    container.innerHTML = renderTestPlanHTML();
    rebindTestPlanFilters();
    if (tpCurrentSheet === 'dfx') {
        tpFocusCurrentMonth();
        applyTPFilters();
        tpInitColResize();
    } else if (tpCurrentSheet === 'personal') {
        tpFocusCurrentMonth();
        applyTPFilters();
    }
    const updateTimeEl2 = document.getElementById('test-plan-update-time');
    if (updateTimeEl2) updateTimeEl2.textContent = new Date().toLocaleString('zh-CN');
}

// ===== API 调用 =====

async function tpLoadOptions() {
    const res = await fetch(`/api/test-plan/options?year=${tpCurPlanYear()}`);
    if (!res.ok) throw new Error(`加载选项失败: ${res.status}`);
    const json = await res.json();
    tpOptionsCache = { versions: json.versions || [], types: json.types || [] };
}

async function tpLoadRows() {
    const res = await fetch(`/api/test-plan/list?year=${tpCurPlanYear()}`);
    if (!res.ok) throw new Error(`加载数据失败: ${res.status}`);
    const json = await res.json();
    tpRowsCache = json.data || [];
}

/**
 * 加载某年份的展示月份配置
 * @param {number} year
 * @returns {Promise<Array<number>>} 月份数组，如 [6,7,8,9,10,11,12]
 */
async function tpLoadYearConfig(year) {
    const res = await fetch(`/api/test-plan/year-config?year=${year}`);
    if (!res.ok) {
        // 加载失败 fallback: 2026 用 6~12，其他年用 1~12
        return year === 2026 ? [6,7,8,9,10,11,12] : [1,2,3,4,5,6,7,8,9,10,11,12];
    }
    const json = await res.json();
    const months = json.months || (year === 2026 ? [6,7,8,9,10,11,12] : [1,2,3,4,5,6,7,8,9,10,11,12]);
    return months.map(m => parseInt(m));
}

// ===== HTML 模板 =====
function renderTestPlanHTML() {
    if (tpCurrentSheet === 'grid') {
        return `
<div class="tp-container">
  <dfx-test-plan-grid style="display:flex;flex-direction:column;min-width:0"></dfx-test-plan-grid>
</div>`;
    }
    if (tpCurrentSheet === 'personal') {
        return `
<div class="tp-container">
  ${renderPersonalFilterBar()}
  ${renderPersonalTable()}
  ${renderPersonalCellEditorModal()}
  ${renderPersonalStyles()}
</div>`;
    }
    if (tpCurrentSheet === 'weekly') {
        return `
<div class="tp-container">
  ${renderWeeklyFilterBar()}
  ${renderWeeklyTables()}
  ${renderWeeklyCellEditorModal()}
  ${renderWeeklyWeekPlanEditorModal()}
  ${renderWeeklyIssueEditorModal()}
  ${renderWpDfxCardProgressEditorModal()}
  ${renderWeeklyStyles()}
</div>`;
    }
    return `
<div class="tp-container">
  ${renderFilterBar()}
  ${renderTable()}
  ${renderLegend()}
  ${renderAddRowModal()}
  ${renderConfirmDialog()}
  ${renderCellEditorModal()}
  ${renderStrategyEditorModal()}
  ${renderImportModal()}
  ${renderStyles()}
</div>`;
}

function renderFilterBar() {
    // 版本/类型选项从 /api/test-plan/options 动态拉取，统一去重+固定顺序
    const versionOptions = tpOptionsCache.versions.map(v => `<div class="option" data-value="${tpEscapeHtml(v)}" onclick="tpToggleVersionCheck(this)"><span class="cb"></span><span>${tpEscapeHtml(v)}</span></div>`).join('');
    const typeOptions = tpMergeTypes(tpOptionsCache.types).map(t => `<div class="option" data-value="${t}" onclick="tpToggleTypeCheck(this)"><span class="cb"></span><span>${t}</span></div>`).join('');
    return `
<div class="filter-bar">
  <div class="filter-group">
    <label>年份：</label>
    <select id="tp-f-year" aria-label="计划年份" onchange="tpSwitchYear(this.value)">
      <option value="2024">2024</option>
      <option value="2025">2025</option>
      <option value="2026" selected>2026</option>
      <option value="2027">2027</option>
      <option value="2028">2028</option>
    </select>
  </div>
  <div class="filter-group">
    <label>月份：</label>
  <div class="month-select-wrapper" id="tp-monthWrapper">
    <div class="trigger" onclick="tpToggleDropdown(event)">
      <span class="value-area" id="tp-monthValue"><span class="placeholder">全部</span></span>
      <span class="arrow" id="tp-monthArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-monthDropdown">
      ${Array.from(tpCurVisibleMonths()).sort((a,b)=>a-b).map(m =>
        `<div class="option" data-value="${m}" onclick="tpToggleCheck(this)"><span class="cb" id="tp-cb-${m}"></span><span>${m}月</span></div>`
      ).join('')}
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpConfirmMonths()">确定</button>
        <button class="btn-clear" onclick="tpClearMonths()">清除</button>
      </div>
    </div>
  </div>
  </div>
  <div class="filter-group">
    <label>版本：</label>
  <div class="month-select-wrapper" id="tp-versionWrapper" style="width:130px;min-width:130px">
    <div class="trigger" onclick="tpToggleDropdownVer(event)">
      <span class="value-area" id="tp-versionValue"><span class="placeholder">全部</span></span>
      <span class="arrow" id="tp-versionArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-versionDropdown">
      ${versionOptions}
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpConfirmVersions()">确定</button>
        <button class="btn-clear" onclick="tpClearVersions()">清除</button>
      </div>
    </div>
  </div>
  </div>
  <div class="filter-group">
    <label>测试类型：</label>
  <div class="month-select-wrapper" id="tp-typeWrapper" style="width:120px;min-width:120px">
    <div class="trigger" onclick="tpToggleDropdownType(event)">
      <span class="value-area" id="tp-typeValue"><span class="placeholder">全部</span></span>
      <span class="arrow" id="tp-typeArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-typeDropdown">
      ${typeOptions}
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpConfirmTypes()">确定</button>
        <button class="btn-clear" onclick="tpClearTypes()">清除</button>
      </div>
    </div>
  </div>
  </div>
  <div class="filter-group">
    <label>特性：</label>
    <input id="tp-f-feature" type="text" placeholder="输入关键词">
  </div>
  <label class="btn outline tp-pne-label" title="勾选后隐藏月度计划为空的记录">
    <input type="checkbox" id="tp-f-plan-not-empty" onchange="tpTogglePlanNotEmpty()"${tpDfxPlanNotEmpty ? ' checked' : ''}>
    <span>计划非空</span>
  </label>
  <button class="btn outline" onclick="tpExpandAll()">全部展开</button>
  <button class="btn outline" onclick="tpCollapseAll()">全部折叠</button>
  <button class="btn outline" onclick="tpResetAll()">重置</button>
  <dfx-button onclick="tpOpenAddRowModal()" data-kind="primary" data-label="+ 新增行"></dfx-button>
  <button class="btn outline" onclick="tpOpenImportModal()">批量导入</button>
  <button class="btn outline" onclick="tpExportXls()">导出 Excel</button>
</div>`;
}

function renderTable() {
    const months = Array.from(tpCurVisibleMonths()).sort((a, b) => a - b);
    const firstRowThs = [];
    const secondRowThs = [];
    const colEls = [];
    // 固定列的 col
    colEls.push('<col style="width:80px">', '<col style="width:72px">', '<col style="width:100px">', '<col style="width:120px">');
    months.forEach(m => {
        const weekCount = tpWeeksCount(m);
        firstRowThs.push(`<th class="month-header" colspan="${weekCount + 1}" data-month="${m}" data-colspan="${weekCount + 1}">${m}月份计划 <button class="fold-btn" onclick="tpToggleMonth(${m})">−</button></th>`);
        secondRowThs.push(`<th class="week-header month-plan-header" data-month="${m}" width="400">月计划<span class="tp-col-resizer" data-month="${m}" data-week="0"></span></th>`);
        // 月计划列 col（默认 400px，可被 localStorage 覆盖）
        const mpWidth = tpGetColWidth(m, 0, 400);
        colEls.push(`<col data-month="${m}" data-week="0" style="width:${mpWidth}px;min-width:200px;max-width:800px">`);
        for (let i = 1; i <= weekCount; i++) {
            secondRowThs.push(`<th class="week-header" data-month="${m}">${tpWeekLabel(m, i)}<span class="tp-col-resizer" data-month="${m}" data-week="${i}"></span></th>`);
            // 周列 col（默认自适应 200px，可被 localStorage 覆盖）
            const wkWidth = tpGetColWidth(m, i, 200);
            colEls.push(`<col data-month="${m}" data-week="${i}" style="width:${wkWidth}px;min-width:100px;max-width:800px">`);
        }
    });
    // 操作列 col
    colEls.push('<col style="width:60px;min-width:60px;max-width:60px">');
    return `
<div class="tp-scroll-wrap">
<table id="tp-plan-table">
<colgroup>${colEls.join('')}</colgroup>
<thead>
  <tr>
    <th class="fixed-col" rowspan="2">版本</th>
    <th class="fixed-col fixed-col-2" rowspan="2">测试类型</th>
    <th class="fixed-col fixed-col-3" rowspan="2">特性</th>
    <th class="fixed-col fixed-col-4" rowspan="2">总体策略</th>
    ${firstRowThs.join('')}
    <th class="fixed-col tp-action-col" rowspan="2">操作</th>
  </tr>
  <tr>${secondRowThs.join('')}</tr>
</thead>
<tbody id="tp-tbody">
  ${renderRows()}
</tbody>
</table>
</div>`;
}

/**
 * 判断某行某月的"计划内容"是否为空：无单元格 / placeholder='/' / 所有周单元格均无卡片
 * 遍历该月全部周（含 week_seq=0 月计划及各周计划），任一带卡片即视为非空。
 */
function tpIsMonthPlanEmpty(r, m) {
    const monthCells = (r.cells && r.cells[String(m)]) || null;
    if (!monthCells) return true;
    const keys = Object.keys(monthCells);
    if (keys.length === 0) return true;
    // 该月任一周的单元格（含 week_seq=0 月计划、以及各周计划列）含卡片即视为非空；
    // '/' 占位视为空，不参与判定
    return !keys.some(ws => {
        const cell = monthCells[ws];
        if (!cell) return false;
        if (cell.placeholder === '/') return false;
        return Array.isArray(cell.cards) && cell.cards.length > 0;
    });
}

function renderRows() {
    // 数据来源：后端 /api/test-plan/list 的返回（已缓存到 tpRowsCache）
    const rows = tpRowsCache;

    const visibleMonths = Array.from(tpCurVisibleMonths()).sort((a, b) => a - b);  // 渲染列用可见月份
    // 全量渲染行：行是否隐藏统一由 applyTPFilters 的 row-hidden 控制；
    // 不能在此按"计划非空"物理过滤，否则取消勾选后 tbody 重建也回不来
    const shownRows = rows;

    let html = '';
    shownRows.forEach(r => {
        const monthCellsHtml = visibleMonths.map(String).map(m => {
            const monthCells = (r.cells && r.cells[m]) || {};
            const weekCount = tpWeeksCount(m);
            // 月计划 + 周列，长度为 weekCount+1（含月计划）
            const expectedLen = weekCount + 1;
            const tds = [];
            for (let i = 0; i < expectedLen; i++) {
                const cell = monthCells[String(i)];
                const isMonthPlan = i === 0;
                const monthPlanClass = isMonthPlan ? ' month-plan' : '';
                if (cell && cell.placeholder === '/') {
                    // placeholder = '/' 显示 "/"，点击可进入编辑器，编辑器内可取消 / 占位
                    tds.push(`<td class="tp-placeholder${monthPlanClass}" data-month="${m}" data-week="${i}" data-row-id="${r.id}" onclick="tpOpenCellEditor(${r.id},${m},${i})">/</td>`);
                } else if (cell && Array.isArray(cell.cards) && cell.cards.length > 0) {
                    const cardsHtml = cell.cards.map(c => renderCard(c)).join('');
                    tds.push(`<td class="${monthPlanClass.trim()}" data-month="${m}" data-week="${i}" data-row-id="${r.id}" onclick="tpOpenCellEditor(${r.id},${m},${i})">${cardsHtml}</td>`);
                } else {
                    tds.push(`<td class="${monthPlanClass.trim()}" data-month="${m}" data-week="${i}" data-row-id="${r.id}" onclick="tpOpenCellEditor(${r.id},${m},${i})"> </td>`);
                }
            }
            return `${tds.join('')}`;
        }).join('');

        html += `<tr data-type="${r.type}" data-version="${r.version}" data-feature="${tpEscapeHtml(r.feature)}" data-row-id="${r.id}">
            <td class="fixed-col">${tpEscapeHtml(r.version)}</td>
            <td class="fixed-col fixed-col-2"><span class="${tpTypeTagClass(r.type)}">${tpEscapeHtml(r.type)}</span></td>
            <td class="fixed-col fixed-col-3">${tpEscapeHtml(r.feature)}</td>
            <td class="fixed-col fixed-col-4 tp-strategy-cell" data-row-id="${r.id}" title="点击编辑总体策略" style="cursor:pointer" onclick="tpOpenStrategyEditor(${r.id})"><div class="tp-strategy-text">${(r.strategy||'').split('\n').filter(x=>x.trim()!=='').map(x=>`<div class="strat-line">${tpEscapeHtml(x)}</div>`).join('') || '<span class="strat-empty">—</span>'}</div><span class="tp-strategy-edit-hint">✎</span></td>
            ${monthCellsHtml}
            <td class="tp-action-col"><button class="tp-delete-btn" onclick="tpConfirmDeleteRow(${r.id}, '${tpEscapeHtml(r.feature).replace(/'/g, "\\'")}')">删除</button></td>
        </tr>`;
    });
    return html;
}

// 卡片渲染：状态文字 + 事项名 + 责任人 + 工作量
// status_text 为空时按 status 自动 fallback 显示默认图标
const TP_DEFAULT_STATUS_TEXT = {
    done: '✓',
    prog: '◐',
    block: '✗',
    todo: '◐',
    neutral: '·'
};

/**
 * 计算某年某月的所有周（按周一开始，周日结束）
 * 第1周 = 该月第一个完整周一~周日段
 * 最后一周可能跨入下月（如 6.29~7.5）
 * @param {number} year
 * @param {number} month  1~12
 * @returns {Array<{seq:number, start:Date, end:Date, label:string}>}
 */
function computeWeeksOfMonth(year, month) {
    const firstDay = new Date(year, month - 1, 1);
    const dayOfWeek = firstDay.getDay(); // 0=周日, 1=周一
    const offsetToFirstMonday = (8 - dayOfWeek) % 7;
    const firstMonday = new Date(year, month - 1, 1 + offsetToFirstMonday);

    const nextMonthFirstDay = new Date(year, month, 1);
    const nextDayOfWeek = nextMonthFirstDay.getDay();
    const nextOffset = (8 - nextDayOfWeek) % 7;
    const nextFirstMonday = new Date(year, month, 1 + nextOffset);

    const totalDays = Math.round((nextFirstMonday - firstMonday) / 86400000);
    const weekCount = Math.round(totalDays / 7);

    const weeks = [];
    for (let i = 0; i < weekCount; i++) {
        const start = new Date(firstMonday.getTime() + i * 7 * 86400000);
        const end = new Date(start.getTime() + 6 * 86400000);
        weeks.push({
            seq: i + 1,
            start,
            end,
            label: `${start.getMonth() + 1}.${start.getDate()}~${end.getMonth() + 1}.${end.getDate()}`
        });
    }
    return weeks;
}

function tpWeeksCount(month) {
    return computeWeeksOfMonth(tpCurPlanYear(), parseInt(month)).length;
}

function tpWeekLabel(month, weekSeq) {
    const weeks = computeWeeksOfMonth(tpCurPlanYear(), parseInt(month));
    const w = weeks[weekSeq - 1];
    return w ? `第${weekSeq}周<br>${w.label}` : `第${weekSeq}周`;
}

function renderCard(card, opts) {
    const status = card.status || 'neutral';
    let rawStatusText = card.status_text || '';
    // status_text 为空时按 status 自动 fallback
    if (!rawStatusText) {
        rawStatusText = TP_DEFAULT_STATUS_TEXT[status] || '';
    }
    // 统一规则：prog 状态时，若 status_text 是纯数字/百分比（没有 ◐ 前缀），自动补 ◐
    if (status === 'prog' && rawStatusText && !rawStatusText.includes('◐')) {
        rawStatusText = '◐ ' + rawStatusText;
    }
    const statusText = tpEscapeHtml(rawStatusText);
    const name = tpEscapeHtml(card.name || '');
    const hideOwnerAndWorkload = !!(opts && opts.hideOwnerAndWorkload);
    const owner = (!hideOwnerAndWorkload && card.owner) ? `<span class="pc-owner">${tpEscapeHtml(card.owner)}</span>` : '';
    const workloadText = (!hideOwnerAndWorkload && card.workload !== null && card.workload !== undefined && card.workload !== '')
        ? '· ' + Number(card.workload) + 'd' : '';
    const workload = workloadText ? `<span class="pc-workload">${workloadText}</span>` : '';
    const wrapClass = card.wrap ? ' wrap' : '';
    const remarkHtml = card.remark ? `<span class="pc-remark" title="${tpEscapeHtml(card.remark)}">${tpEscapeHtml(card.remark)}</span>` : '';
    return `<div class="plan-card ${status}${wrapClass}"><div class="pc-main"><span class="pc-status">${statusText}</span><span class="pc-name">${name}</span></div>${owner||workload||remarkHtml?`<div class="pc-meta">${owner}${workload}${remarkHtml}</div>`:""}</div>`;
}

// 渲染"周计划"页"周计划"列的 DFX 第N周计划卡片
// 复用 DFX 测试计划 plan-card 样式（renderCard），额外显示 version/type tag
function renderDfxWeekCard(card) {
    const status = card.status || 'neutral';
    let rawStatusText = card.status_text || '';
    if (!rawStatusText) rawStatusText = TP_DEFAULT_STATUS_TEXT[status] || '';
    if (status === 'prog' && rawStatusText && !rawStatusText.includes('◐')) {
        rawStatusText = '◐ ' + rawStatusText;
    }
    const statusText = tpEscapeHtml(rawStatusText);
    const name = tpEscapeHtml(card.name || '');
    const workloadText = card.workload !== null && card.workload !== undefined && card.workload !== ''
        ? '· ' + Number(card.workload) + 'd' : '';
    const workload = workloadText ? `<span class="pc-workload">${workloadText}</span>` : '';
    // version/type 作为 tag 显示在 meta 区，避免与 DFX 页面卡片样式不一致
    const typeTagClass = tpTypeTagClass(card.type);
    const versionTag = card.version ? `<span class="pc-version">${tpEscapeHtml(card.version)}</span>` : '';
    const typeTag = card.type ? `<span class="pc-type-tag ${typeTagClass}">${tpEscapeHtml(card.type)}</span>` : '';
    // 周计划页的 DFX 卡片不展示"责任人"（@姓名工号），只展示版本/类型/工作量
    const metaChildren = versionTag + typeTag + workload;
    const cardId = card.id ? Number(card.id) : null;
    const editableAttrs = cardId
        ? `data-card-id="${cardId}" onclick="tpWpOpenDfxCardProgressEditor(${cardId})"`
        : '';
    const extraClass = cardId ? ' wp-dfx-card' : '';
    return `<div class="plan-card ${status}${extraClass}"${editableAttrs ? ' ' + editableAttrs : ''}><div class="pc-main"><span class="pc-status">${statusText}</span><span class="pc-name">${name}</span></div>${metaChildren?`<div class="pc-meta">${metaChildren}</div>`:""}</div>`;
}

// 工具函数
function tpEscapeHtml(s) {
    if (s === null || s === undefined) return '';
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function tpTypeTagClass(type) {
    const map = {
        '可靠性': 'tag-kekao',
        '性能': 'tag-xingneng',
        '稳定性': 'tag-wending',
        '大集群': 'tag-daqunji'
    };
    return map[type] || 'tag-kekao';
}

function renderLegend() {
    return '';
}

// ===== 新增行模态框 =====
function renderAddRowModal() {
    // 版本下拉选项 + 允许手动输入（用 datalist 实现）
    const versionOptions = tpOptionsCache.versions.map(v => `<option value="${v}"></option>`).join('');
    // 测试类型从 API 拉取，去重后渲染；保留固定顺序
    const typeOptions = tpMergeTypes(tpOptionsCache.types).map(t => `<option value="${t}">${t}</option>`).join('');
    return `
<dialog class="modal tp-modal" id="tp-add-row-modal" aria-labelledby="tp-add-row-title">
  <div class="modal-content" style="max-width:480px">
    <div class="modal-header">
      <h2 class="modal-title" id="tp-add-row-title">新增测试计划行</h2>
      <button class="btn btn-secondary" onclick="tpCloseAddRowModal()" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div class="modal-body">
      <div style="display:flex;flex-direction:column;gap:14px">
        <div>
          <label class="filter-label" for="tp-add-version">版本 *</label>
          <input id="tp-add-version" autofocus list="tp-version-list" style="width:100%;margin-top:4px" placeholder="选择或输入版本">
          <datalist id="tp-version-list">${versionOptions}</datalist>
        </div>
        <div>
          <label class="filter-label" for="tp-add-type">测试类型 *</label>
          <select id="tp-add-type" style="width:100%;margin-top:4px">
            <option value="">请选择</option>
            ${typeOptions}
          </select>
        </div>
        <div>
          <label class="filter-label" for="tp-add-feature">特性名称 *</label>
          <input id="tp-add-feature" style="width:100%;margin-top:4px" placeholder="如 Epic1 HCI外置存储双活功能">
        </div>
        <div>
          <label class="filter-label" for="tp-add-strategy">总体测试策略</label>
          <textarea id="tp-add-strategy" style="width:100%;margin-top:4px;min-height:60px;resize:vertical" placeholder="可靠性基线测试+混沌故障测试+..."></textarea>
        </div>
        <div>
          <label class="filter-label" for="tp-add-sort">排序值</label>
          <input id="tp-add-sort" type="number" style="width:100%;margin-top:4px" value="0" placeholder="越大越靠前"><div style="font-size:11px;color:var(--t2);margin-top:4px;line-height:1.5">数值越大, 该特性行在同版本同类型下显示越靠前; 默认0, 相同值按特性名排序</div>
        </div>
      </div>
    </div>
    <div class="modal-footer">
      <dfx-button onclick="tpCloseAddRowModal()" data-kind="default" data-label="取消"></dfx-button>
      <button class="btn btn-primary" id="tp-add-submit-btn" onclick="tpSubmitAddRow()">提交</button>
    </div>
  </div>
</dialog>`;
}

function tpOpenAddRowModal() {
    const modal = document.getElementById('tp-add-row-modal');
    if (!modal) return;
    document.getElementById('tp-add-version').value = '';
    document.getElementById('tp-add-type').value = '';
    document.getElementById('tp-add-feature').value = '';
    document.getElementById('tp-add-strategy').value = '';
    document.getElementById('tp-add-sort').value = '0';
    if (!modal.open) modal.showModal();
}

function tpCloseAddRowModal() {
    const modal = document.getElementById('tp-add-row-modal');
    modal?.close();
}

async function tpSubmitAddRow() {
    const version = document.getElementById('tp-add-version').value.trim();
    const type = document.getElementById('tp-add-type').value.trim();
    const feature = document.getElementById('tp-add-feature').value.trim();
    const strategy = document.getElementById('tp-add-strategy').value.trim();
    const sort = parseInt(document.getElementById('tp-add-sort').value) || 0;

    if (!version) { alert('请填写版本'); return; }
    if (!type) { alert('请选择测试类型'); return; }
    if (!feature) { alert('请填写特性名称'); return; }

    const btn = document.getElementById('tp-add-submit-btn');
    btn.disabled = true;
    btn.textContent = '提交中...';
    try {
        const res = await fetch('/api/test-plan/row', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ year: tpCurPlanYear(), version, type, feature, strategy, sort })
        });
        const json = await res.json();
        if (!res.ok) {
            tpNotify('新增失败', json.error || String(res.status), 'error');
            return;
        }
        tpCloseAddRowModal();
        await tpLoadRows();
        await tpRefreshTableBody();
    } catch (e) {
        tpNotify('新增失败', e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '提交';
    }
}

// ===== 删除行确认对话框 =====
function renderConfirmDialog() {
    return `
<div class="modal tp-modal" id="tp-confirm-modal" style="display:none">
  <div class="modal-content" style="max-width:400px">
    <div class="modal-header">
      <div class="modal-title">确认删除</div>
      <button class="btn btn-secondary" onclick="tpCloseConfirmModal()" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div class="modal-body" id="tp-confirm-body">确定要删除吗？</div>
    <div class="modal-footer">
      <dfx-button onclick="tpCloseConfirmModal()" data-kind="default" data-label="取消"></dfx-button>
      <button class="btn btn-danger" id="tp-confirm-ok-btn">确定删除</button>
    </div>
  </div>
</div>`;
}

let tpPendingDeleteRowId = null;
let tpPendingDeleteFeature = '';

function tpConfirmDeleteRow(rowId, feature) {
    tpPendingDeleteRowId = rowId;
    tpPendingDeleteFeature = feature;
    const body = document.getElementById('tp-confirm-body');
    body.textContent = `确定要删除特性 [${feature}] 吗？删除后该行所有月份的排期数据将一并清除，无法恢复。`;
    document.getElementById('tp-confirm-modal').style.display = 'flex';
    // 绑定一次性确定按钮
    const okBtn = document.getElementById('tp-confirm-ok-btn');
    okBtn.onclick = tpExecuteDeleteRow;
}

function tpCloseConfirmModal() {
    document.getElementById('tp-confirm-modal').style.display = 'none';
    tpPendingDeleteRowId = null;
}

async function tpExecuteDeleteRow() {
    if (!tpPendingDeleteRowId) return;
    const okBtn = document.getElementById('tp-confirm-ok-btn');
    okBtn.disabled = true;
    okBtn.textContent = '删除中...';
    try {
        const res = await fetch(`/api/test-plan/row/${tpPendingDeleteRowId}`, { method: 'DELETE' });
        const json = await res.json();
        if (!res.ok) {
            tpNotify('删除失败', json.error || String(res.status), 'error');
            return;
        }
        tpCloseConfirmModal();
        await tpLoadRows();
        await tpRefreshTableBody();
    } catch (e) {
        tpNotify('删除失败', e.message, 'error');
    } finally {
        okBtn.disabled = false;
        okBtn.textContent = '确定删除';
    }
}

// ===== 单元格编辑模态框 =====

// 渲染编辑单元格模态框外壳（空内容，tpOpenCellEditor 时填入）
function renderCellEditorModal() {
    return `
<div class="modal tp-modal" id="tp-cell-editor-modal" style="display:none">
  <div class="modal-content" style="max-width:720px;max-height:80vh;overflow:auto;display:flex;flex-direction:column">
    <div class="modal-header">
      <div class="modal-title" id="tp-cell-editor-title">编辑单元格</div>
      <button class="btn btn-secondary" onclick="tpCloseCellEditor()" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div class="modal-body" id="tp-cell-editor-body" style="flex:1"></div>
    <div class="modal-footer">
      <button class="btn btn-secondary" onclick="tpFormatCellEditorTextarea()">整理为标准格式</button>
      <dfx-button onclick="tpCloseCellEditor()" data-kind="default" data-label="取消"></dfx-button>
      <button class="btn btn-primary" id="tp-cell-editor-submit-btn" onclick="tpSubmitCellEditor()">保存</button>
    </div>
  </div>
</div>`;
}

function tpCloseCellEditor() {
    const modal = document.getElementById('tp-cell-editor-modal');
    if (modal) modal.style.display = 'none';
    tpEditingCell = null;
}

// 打开单元格编辑器
function tpOpenCellEditor(rowId, month, weekSeq) {
    const row = tpRowsCache.find(r => r.id === rowId);
    if (!row) return;
    const monthStr = String(month);
    const weekStr = String(weekSeq);
    const cellData = (row.cells && row.cells[monthStr] && row.cells[monthStr][weekStr]) || {};
    // 深拷贝卡片数组
    const cards = Array.isArray(cellData.cards)
        ? cellData.cards.map(c => ({ ...c }))
        : [];

    tpEditingCell = {
        rowId: rowId,
        month: month,
        weekSeq: weekSeq,
        versionLock: row.version_lock,
        placeholder: cellData.placeholder || null,
        cards: cards,
        // 行元信息（用于标题）
        version: row.version,
        type: row.type,
        feature: row.feature
    };

    tpRenderCellEditorBody();
    document.getElementById('tp-cell-editor-modal').style.display = 'flex';
}

// 渲染模态框正文
function tpRenderCellEditorBody() {
    const ec = tpEditingCell;
    if (!ec) return;
    const weekLabel = ec.weekSeq === 0 ? '月计划' : `第${ec.weekSeq}周`;
    const title = `编辑单元格 - ${tpEscapeHtml(ec.version)} / ${tpEscapeHtml(ec.type)} / ${tpEscapeHtml(ec.feature)} · ${ec.month}月 ${weekLabel}`;
    document.getElementById('tp-cell-editor-title').textContent = title;
    // 根据周/月计划调整 placeholder 标签
    const placeholderLabel = ec.weekSeq === 0 ? '标记本月不参与' : '标记本周不参与';
    const placeholderChecked = ec.placeholder === '/' ? 'checked' : '';

    // 月计划用整体文本编辑（4 字段单段），周计划用 [计划]+[进展] 双段文本
    const bodyHtml = ec.weekSeq === 0
        ? tpRenderMonthPlanEditorBody(ec, { placeholderChecked, placeholderLabel })
        : tpRenderWeekPlanEditorBody(ec, { placeholderChecked, placeholderLabel });
    document.getElementById('tp-cell-editor-body').innerHTML = bodyHtml;

    // 月计划/周计划统一用 textarea 自身滚动条，模态框不强制 max-height
    const modalContent = document.querySelector('#tp-cell-editor-modal .modal-content');
    if (modalContent) {
        modalContent.style.maxHeight = '';
        modalContent.style.overflow = '';
    }
}

// ===== 月计划文本编辑模式 =====
// 把 cards 数组序列化为可编辑的文本格式
function tpSerializeCardsToText(cards) {
    if (!Array.isArray(cards) || cards.length === 0) return '';
    return cards.map((c, idx) => {
        const name = c.name || '';
        const owner = c.owner || '';
        // 进展：根据 status 转换为文本
        let progress = '';
        if (c.status === 'done') {
            progress = '~~已完成~~';
        } else if (c.status === 'block') {
            progress = '~~阻塞~~';
        } else if (c.status === 'prog') {
            // prog 状态用 status_text 中的百分比（去掉 ◐ 前缀）
            progress = (c.status_text || '').replace(/^◐\s*/, '');
        } else {
            // todo 或其它：status_text 直接显示（通常为空）
            progress = c.status_text || '';
        }
        const workload = c.workload !== null && c.workload !== undefined && c.workload !== ''
            ? c.workload : '';
        const remarkText = c.remark || '';
        const remarkLine = remarkText ? `\n  5）备注：${remarkText}` : '';
        return `事项${idx + 1}：
  1）${name}
  2）责任人：${owner}
  3）工作量：${workload}人天
  4）进展：${progress}${remarkLine}`;
    }).join('\n');
}

// 把文本格式解析回 cards 数组
function tpParseTextToCards(text) {
    if (!text || !text.trim()) return [];
    const cards = [];
    // 按 "事项N：" 切分
    const itemRegex = /事项\s*(\d+)\s*：([\s\S]*?)(?=事项\s*\d+\s*：|$)/g;
    let m;
    let itemIdx = 0;
    while ((m = itemRegex.exec(text)) !== null) {
        itemIdx++;
        const body = m[2].trim();
        // 提取 4 个字段
        // 1）name：从 "1）..." 到 "2）" 之间
        // 2）owner：从 "2）责任人：..." 到 "3）"
        // 3）workload：从 "3）工作量：...人天" 到 "4）"
        // 4）progress：从 "4）..." 到末尾或下一事项

        const nameMatch = body.match(/^1[）)]\s*([\s\S]*?)(?=\n\s*2[）)]|\n2[）)]|$)/);
        const ownerMatch = body.match(/2[）)]\s*责任人[:：]\s*@?([^\n；;,，]+)/);
        const wlMatch = body.match(/3[）)]\s*工作量[:：]\s*(\d+(?:\.\d+)?)\s*人天/);
        const progMatch = body.match(/4[）)]\s*进展[:：]\s*([\s\S]*?)(?=\n\s*5[）)]|$)/);
        const remarkMatch = body.match(/5[）)]\s*备注[:：]\s*([\s\S]*?)$/);

        // 字段校验
        if (!nameMatch || !nameMatch[1].trim()) {
            throw new Error(`事项${itemIdx} 缺少事项描述（1）字段）`);
        }
        if (!ownerMatch) {
            throw new Error(`事项${itemIdx} 缺少责任人（2）字段）`);
        }
        if (!wlMatch) {
            throw new Error(`事项${itemIdx} 缺少工作量（3）字段）或格式错误（应为"X人天"）`);
        }
        if (!progMatch) {
            throw new Error(`事项${itemIdx} 缺少进展（4）字段）`);
        }

        const name = nameMatch[1].trim().replace(/[；;]\s*$/, '');
        // 规范化 owner 为 "@姓名工号"
        const ownerRaw = ownerMatch[1].trim();
        const owner = tpNormalizeOwner(ownerRaw);
        if (!owner || !owner.startsWith('@')) {
            throw new Error(`事项${itemIdx} 责任人格式错误：${ownerRaw}（应为"姓名工号"或"@姓名工号"）`);
        }
        const workload = parseFloat(wlMatch[1]);
        if (isNaN(workload) || workload < 0 || workload > 999.9) {
            throw new Error(`事项${itemIdx} 工作量必须为 0~999.9 之间的数字`);
        }

        // 解析 progress → status + status_text
        const progressRaw = progMatch[1].trim();
        let status = 'todo';
        let status_text = '';
        if (progressRaw === '~~已完成~~' || progressRaw === '已完成') {
            status = 'done';
            status_text = '';
        } else if (progressRaw === '~~阻塞~~' || progressRaw === '阻塞') {
            status = 'block';
            status_text = '';
        } else if (progressRaw === '' ) {
            status = 'todo';
            status_text = '';
        } else {
            // prog 状态：status_text 保存百分比文本
            status = 'prog';
            status_text = progressRaw;
        }

        cards.push({
            status,
            status_text,
            name,
            owner,
            workload,
            remark: remarkMatch ? remarkMatch[1].trim() : '',
            wrap: false
        });
    }
    if (itemIdx === 0) {
        throw new Error('未识别到任何事项（需以"事项N："开头）');
    }
    return cards;
}

// 渲染月计划文本编辑器正文
function tpRenderMonthPlanEditorBody(ec, opts) {
    const placeholderChecked = (opts && opts.placeholderChecked) || '';
    const placeholderLabel = (opts && opts.placeholderLabel) || '标记本月不参与';
    const text = tpSerializeCardsToText(ec.cards);
    const disabledStyle = ec.placeholder === '/' ? 'opacity:0.5;pointer-events:none' : '';
    const sampleText = `事项1：
  1）完成HCI7.0.0 SRM容灾测试方案设计；
  2）责任人：@郝伟59032；
  3）工作量：5人天；
  4）进展：~~已完成~~
事项2：
  1）双活IO基线测试执行；
  2）责任人：@罗旭79579；
  3）工作量：3人天；
  4）进展：60%`;
    return `
      <div style="margin-bottom:10px">
        <label style="font-size:12px;color:var(--t2);display:flex;align-items:center;gap:6px;cursor:pointer">
          <input type="checkbox" id="tp-cell-placeholder-cb" ${placeholderChecked} onchange="tpTogglePlaceholderInEditor(this.checked)">
          <span id="tp-placeholder-label">${tpEscapeHtml(placeholderLabel)}</span> (placeholder='/')
        </label>
      </div>
      <div style="margin-bottom:8px;padding:8px 12px;background:var(--surface);border-radius:4px;font-size:11px;color:var(--t2);line-height:1.6">
        <div style="font-weight:600;color:var(--t);margin-bottom:4px">格式说明</div>
        <div>• 每个事项以 <code>事项N：</code> 开头，N 为 1~99 数字</div>
        <div>• 4 个字段（必须按顺序）：1）事项描述 / 2）责任人：@姓名工号 / 3）工作量：X人天 / 4）进展</div>
        <div>• 进展取值：<code>~~已完成~~</code> = 完成 / <code>~~阻塞~~</code> = 阻塞 / 百分比如 <code>60%</code> = 进行中 / 空 = 待办</div>
      </div>
      <div id="tp-cell-cards-list" style="${disabledStyle}">
        <textarea id="tp-mp-text" rows="20" style="width:100%;font-family:Consolas,Monaco,'Courier New',monospace;font-size:13px;line-height:1.5;padding:8px;resize:vertical;min-height:300px;box-sizing:border-box" placeholder="${tpEscapeHtml(sampleText)}">${tpEscapeHtml(text)}</textarea>
      </div>`;
}

// ===== 周计划双段文本编辑模式 =====
// 把 cards 数组序列化为 [计划]+[进展] 双段文本
function tpSerializeCardsToWeekText(cards) {
    if (!Array.isArray(cards) || cards.length === 0) return '[计划]\n\n[进展]';
    const planLines = cards.map((c, idx) => {
        const name = c.name || '';
        const owner = c.owner || '';
        const workload = (c.workload !== null && c.workload !== undefined && c.workload !== '') ? c.workload : '';
        const lines = [`事项${idx + 1}：`, `  1）${name}`];
        if (owner) lines.push(`  2）责任人：${owner}`);
        if (workload !== '') lines.push(`  3）工作量：${workload}人天`);
        return lines.join('\n');
    }).join('\n');

    const progLines = cards.map((c, idx) => {
        let progress = '';
        if (c.status === 'done') progress = '~~已完成~~';
        else if (c.status === 'block') progress = '~~阻塞~~';
        else if (c.status === 'prog') progress = (c.status_text || '').replace(/^◐\s*/, '');
        else progress = c.status_text || '';
        const remark = c.remark || '';
        const remarkLine = remark ? `\n  2）备注：${remark}` : '';
        return `事项${idx + 1}：
  1）进展：${progress}${remarkLine}`;
    }).join('\n');

    return `[计划]\n${planLines}\n\n[进展]\n${progLines}`;
}

// 把 [计划]+[进展] 双段文本解析回 cards 数组
// 规则：按"事项N"序号对齐合并 [计划] 与 [进展]
function tpParseWeekTextToCards(text) {
    if (!text || !text.trim()) return [];
    // 切出 [计划] 段和 [进展] 段
    const planMatch = text.match(/\[计划\]([\s\S]*?)(?=\[进展\]|$)/);
    const progMatch = text.match(/\[进展\]([\s\S]*?)$/);
    if (!planMatch) throw new Error('未找到 [计划] 段');
    if (!progMatch) throw new Error('未找到 [进展] 段');

    const planText = planMatch[1].trim();
    const progText = progMatch[1].trim();

    const planItems = parseWeekPlanItems(planText);
    const progItems = parseWeekProgressItems(progText);

    if (planItems.length === 0 && progItems.length === 0) {
        // 两段都为空：不抛错，让下方的 empty-check 处理（允许保存空）
        return [];
    }
    if (planItems.length === 0) throw new Error('[计划] 段未识别到任何事项');
    if (progItems.length === 0) throw new Error('[进展] 段未识别到任何事项');

    // 按序号合并：以 [计划] 的事项为基础，从 [进展] 取对应序号的 status/remark
    const progMap = {};
    for (const p of progItems) progMap[p.idx] = p;
    const cards = [];
    for (const p of planItems) {
        const prog = progMap[p.idx];
        if (!prog) {
            throw new Error(`[进展] 段缺少事项${p.idx} 的进展`);
        }
        cards.push({
            status: prog.status,
            status_text: prog.status_text,
            remark: prog.remark || '',
            name: p.name,
            owner: p.owner,
            workload: p.workload,
            wrap: false
        });
    }
    // [进展] 段如果出现 [计划] 段没有的序号
    for (const progIdx of Object.keys(progMap)) {
        if (!planItems.find(p => p.idx === parseInt(progIdx))) {
            throw new Error(`[进展] 段出现 [计划] 段没有的事项${progIdx}`);
        }
    }
    return cards;
}

// 解析 [计划] 段：每个事项含 name/owner/workload
function parseWeekPlanItems(text) {
    const items = [];
    const itemRegex = /事项\s*(\d+)\s*：([\s\S]*?)(?=事项\s*\d+\s*：|$)/g;
    let m;
    while ((m = itemRegex.exec(text)) !== null) {
        const idx = parseInt(m[1]);
        const body = m[2].trim();
        const nameMatch = body.match(/^1[）)]\s*([\s\S]*?)(?=\n\s*2[）)]|\n2[）)]|$)/);
        const ownerMatch = body.match(/2[）)]\s*责任人[:：]\s*@?([^\n；;,，]+)/);
        const wlMatch = body.match(/3[）)]\s*工作量[:：]\s*(\d+(?:\.\d+)?)\s*人天/);
        if (!nameMatch || !nameMatch[1].trim()) throw new Error(`[计划]事项${idx} 缺少事项描述（1）字段`);
        const name = nameMatch[1].trim().replace(/[；;]\s*$/, '');
        // 2）责任人 和 3）工作量 为可选字段（周计划"第N周"列不展示，缺失时存空）
        let owner = '';
        if (ownerMatch) {
            const ownerRaw = ownerMatch[1].trim();
            const normalized = tpNormalizeOwner(ownerRaw);
            if (!normalized || !normalized.startsWith('@')) {
                throw new Error(`[计划]事项${idx} 责任人格式错误：${ownerRaw}（应为"姓名工号"或"@姓名工号"）`);
            }
            owner = normalized;
        }
        let workload = 0;
        if (wlMatch) {
            const wl = parseFloat(wlMatch[1]);
            if (isNaN(wl) || wl < 0 || wl > 999.9) {
                throw new Error(`[计划]事项${idx} 工作量必须为 0~999.9 之间的数字`);
            }
            workload = wl;
        }
        items.push({ idx, name, owner, workload });
    }
    return items;
}

// 解析 [进展] 段：每个事项含 progress/remark
function parseWeekProgressItems(text) {
    const items = [];
    const itemRegex = /事项\s*(\d+)\s*：([\s\S]*?)(?=事项\s*\d+\s*：|$)/g;
    let m;
    while ((m = itemRegex.exec(text)) !== null) {
        const idx = parseInt(m[1]);
        const body = m[2].trim();
        const progMatch = body.match(/^1[）)]\s*进展[:：]\s*([\s\S]*?)(?=\n\s*2[）)]|\n2[）)]|$)/);
        const remarkMatch = body.match(/2[）)]\s*备注[:：]\s*([\s\S]*?)$/);
        if (!progMatch) throw new Error(`[进展]事项${idx} 缺少进展（1）字段`);
        const progressRaw = progMatch[1].trim().replace(/[；;]\s*$/, '');
        let status = 'todo';
        let status_text = '';
        if (progressRaw === '~~已完成~~' || progressRaw === '已完成') {
            status = 'done';
        } else if (progressRaw === '~~阻塞~~' || progressRaw === '阻塞') {
            status = 'block';
        } else if (progressRaw === '') {
            status = 'todo';
        } else {
            status = 'prog';
            status_text = progressRaw;
        }
        const remark = remarkMatch ? remarkMatch[1].trim().replace(/[；;]\s*$/, '') : '';
        items.push({ idx, status, status_text, remark });
    }
    return items;
}

// 解析"编辑周计划"模态产出的 3 字段单段文本（[id:bbpjow] 格式）为卡片数组
// 格式：事项N: 1）描述 / 2）工作量：X人天 / 3）进展：YY
// 解析失败时返回 null（让调用方回退到原始文本展示）
function tpParseWeekPlanContentToCards(text) {
    if (!text || !text.trim()) return [];
    // 必须包含至少一个"事项N："结构，否则视为自由文本回退
    if (!/事项\s*\d+\s*：/.test(text)) return null;
    const items = [];
    const itemRegex = /事项\s*(\d+)\s*：([\s\S]*?)(?=事项\s*\d+\s*：|$)/g;
    let m;
    while ((m = itemRegex.exec(text)) !== null) {
        const idx = parseInt(m[1]);
        const body = m[2].trim();
        // 1）描述：取到下一个 2） 字段或行尾
        const nameMatch = body.match(/^1[）)]\s*([\s\S]*?)(?=\n\s*2[）)]|\n2[）)]|$)/);
        if (!nameMatch || !nameMatch[1].trim()) return null;
        const name = nameMatch[1].trim().replace(/[；;]\s*$/, '');
        // 2）工作量：X人天（可选）
        let workload = 0;
        const wlMatch = body.match(/2[）)]\s*工作量[:：]\s*(\d+(?:\.\d+)?)\s*人天/);
        if (wlMatch) {
            const wl = parseFloat(wlMatch[1]);
            if (isNaN(wl) || wl < 0 || wl > 999.9) return null;
            workload = wl;
        }
        // 3）进展：YY（可选；缺失视为 todo）
        let status = 'todo';
        let status_text = '';
        const progMatch = body.match(/3[）)]\s*进展[:：]\s*([\s\S]*?)(?=\n\s*4[）)]|\n4[）)]|$)/);
        if (progMatch) {
            const progressRaw = progMatch[1].trim().replace(/[；;]\s*$/, '');
            if (progressRaw === '~~已完成~~' || progressRaw === '已完成') {
                status = 'done';
            } else if (progressRaw === '~~阻塞~~' || progressRaw === '阻塞') {
                status = 'block';
            } else if (progressRaw === '') {
                status = 'todo';
            } else {
                status = 'prog';
                status_text = progressRaw;
            }
        }
        items.push({ idx, name, workload, status, status_text });
    }
    if (items.length === 0) return null;
    return items;
}

// 把"编辑周计划"3 字段文本渲染为 plan-card 卡片样式（与 DFX 卡片视觉一致）
function renderWeekPlanContentCards(text) {
    const cards = tpParseWeekPlanContentToCards(text);
    if (cards === null) {
        // 解析失败：回退到原始文本展示
        return text ? tpEscapeHtml(text).replace(/\n/g, '<br>') : '<span class="wp-empty">点击输入</span>';
    }
    if (cards.length === 0) return '<span class="wp-empty">点击输入</span>';
    return cards.map(c => {
        const status = c.status || 'todo';
        let rawStatusText = c.status_text || '';
        if (!rawStatusText) rawStatusText = TP_DEFAULT_STATUS_TEXT[status] || '';
        if (status === 'prog' && rawStatusText && !rawStatusText.includes('◐')) {
            rawStatusText = '◐ ' + rawStatusText;
        }
        const statusHtml = tpEscapeHtml(rawStatusText);
        const name = tpEscapeHtml(c.name || '');
        const workloadText = (c.workload !== null && c.workload !== undefined && c.workload !== 0)
            ? '· ' + Number(c.workload) + 'd' : '';
        const workload = workloadText ? `<span class="pc-workload">${workloadText}</span>` : '';
        const metaChildren = workload;
        return `<div class="plan-card ${status}"><div class="pc-main"><span class="pc-status">${statusHtml}</span><span class="pc-name">${name}</span></div>${metaChildren?`<div class="pc-meta">${metaChildren}</div>`:""}</div>`;
    }).join('');
}

// 渲染周计划双段文本编辑器正文
function tpRenderWeekPlanEditorBody(ec, opts) {
    const placeholderChecked = (opts && opts.placeholderChecked) || '';
    const placeholderLabel = (opts && opts.placeholderLabel) || '标记本周不参与';
    const text = tpSerializeCardsToWeekText(ec.cards);
    const disabledStyle = ec.placeholder === '/' ? 'opacity:0.5;pointer-events:none' : '';
    const sampleText = `[计划]
事项1：
  1）完成HCI7.0.0 SRM容灾测试方案设计；
  2）责任人：@郝伟59032；
  3）工作量：5人天；

[进展]
事项1:
  1）进展：60%；
  2）备注：由于事项调整，未全部完成
  `;
    return `
      <div style="margin-bottom:10px">
        <label style="font-size:12px;color:var(--t2);display:flex;align-items:center;gap:6px;cursor:pointer">
          <input type="checkbox" id="tp-cell-placeholder-cb" ${placeholderChecked} onchange="tpTogglePlaceholderInEditor(this.checked)">
          <span id="tp-placeholder-label">${tpEscapeHtml(placeholderLabel)}</span> (placeholder='/')
        </label>
      </div>
      <div style="margin-bottom:8px;padding:8px 12px;background:var(--surface);border-radius:4px;font-size:11px;color:var(--t2);line-height:1.6">
        <div style="font-weight:600;color:var(--t);margin-bottom:4px">格式说明</div>
        <div>• 文本分两段：以 <code>[计划]</code> 和 <code>[进展]</code> 各开一段</div>
        <div>• [计划] 段：3 个字段（必须按顺序）1）事项描述 / 2）责任人：@姓名工号 / 3）工作量：X人天</div>
        <div>• [进展] 段：1）进展（<code>~~已完成~~</code>/<code>~~阻塞~~</code>/百分比/空） 2）备注：可选，缺少则省略 2）行</div>
        <div>• 两段事项按"事项N"序号对齐合并，序号必须一一对应</div>
      </div>
      <div id="tp-cell-cards-list" style="${disabledStyle}">
        <textarea id="tp-mp-text" rows="24" style="width:100%;font-family:Consolas,Monaco,'Courier New',monospace;font-size:13px;line-height:1.5;padding:8px;resize:vertical;min-height:360px;box-sizing:border-box" placeholder="${tpEscapeHtml(sampleText)}">${tpEscapeHtml(text)}</textarea>
      </div>`;
}

// 渲染单张子卡片块
// 责任人下拉框选项（17 人，value 用 @姓名+工号 格式与 seed 数据一致）
const TP_OWNER_OPTIONS = [
    '瞿佳胜(36134)', '程祖钊(63369)', '郝伟(59032)', '黄京源(84417)',
    '梁锦荣(49275)', 'sample-user(00000)', '罗旭(79579)', '卢正勇(22582)',
    '彭希(66513)', '丘瑞威(w62018)', '宋俊肖(14101)', '汪仕鑫(00000)',
    '吴伟鹏(99823)', '许昌胜(00000)', '严由欣(50624)', '员佳毅(00000)',
    '朱国方(88043)'
];

/**
 * 把 owner 值规范化为 "@姓名工号" 格式（无括号）
 * 兼容传入 "@梁锦荣49275"、"梁锦荣(49275)"、"梁锦荣49275" 等格式
 */
function tpNormalizeOwner(raw) {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    // 提取 "姓名" 和 "工号" 两部分，去除中间的括号
    // 匹配 "@姓名(工号)" 或 "@姓名工号" 或 "姓名(工号)" 或 "姓名工号"
    const m = trimmed.match(/^@?([^(]+)\(?([A-Za-z0-9]+)\)?$/);
    if (m) {
        return `@${m[1]}${m[2]}`;
    }
    return trimmed;
}

// ===== 整理为标准格式按钮（宽松解析） =====
// 把任意用户输入的文本宽松解析为 items 数组，再用现有 tpSerialize* 输出标准格式。
// 设计：空行分事项、行首关键字识别字段、[计划]/[进展] 段标题合并、缺字段留空占位。
function tpLooseParseItems(text) {
    if (!text || !text.trim()) return [];

    // 1. 段标题兼容：切出 [计划]/[进展] 段，每段独立解析再按序号合并
    const hasPlanSeg = /\[计划\]/.test(text);
    const hasProgSeg = /\[进展\]/.test(text);

    if (hasPlanSeg || hasProgSeg) {
        const planMatch = text.match(/\[计划\]([\s\S]*?)(?=\[进展\]|$)/);
        const progMatch = text.match(/\[进展\]([\s\S]*?)$/);
        const planItems = planMatch ? parseLooseItemsInSegment(planMatch[1]) : [];
        const progItems = progMatch ? parseLooseItemsInSegment(progMatch[1]) : [];
        if (planItems.length === 0 && progItems.length === 0) return [];

        // [进展] 段事项名称永远沿用 [计划] 段，按出现顺序对齐（不依赖 idx）
        // 1) [计划] 段有事项：[进展] 段按出现顺序对齐到 [计划] 段事项（[进展] 段 name 丢弃）
        // 2) [计划] 段无事项、[进展] 段有：用 [进展] 段自己的 idx/name
        if (planItems.length > 0) {
            const result = planItems.map((p, i) => {
                const g = progItems[i] || {};
                return {
                    idx: p.idx,
                    name: p.name || '',
                    owner: p.owner || '',
                    workload: p.workload !== undefined && p.workload !== null ? p.workload : null,
                    status: g.status || p.status || 'todo',
                    status_text: g.status_text !== undefined ? g.status_text : (p.status_text || ''),
                    remark: g.remark || p.remark || ''
                };
            });
            // [进展] 段多于 [计划] 段：把多余的 [进展] 段事项补到末尾（名称留空，由后续序列化保留序号）
            for (let i = planItems.length; i < progItems.length; i++) {
                const g = progItems[i];
                result.push({
                    idx: g.idx,
                    name: '',
                    owner: '',
                    workload: null,
                    status: g.status || 'todo',
                    status_text: g.status_text || '',
                    remark: g.remark || ''
                });
            }
            return result;
        }
        // [计划] 段为空：直接返回 [进展] 段事项
        return progItems;
    }

    // 2. 无段标题：整段视为 [计划]，进展也按行内"进展:"关键字识别
    return parseLooseItemsInSegment(text);

    // 解析段内文本：空行 / 行首编号切事项，行首关键字识别字段，描述尾随工作量兼容
    function parseLooseItemsInSegment(segText) {
        const out = [];
        // 1. 先按空行切成"段块"
        const blocks = segText.split(/\n\s*\n+/).map(b => b.trim()).filter(b => b);
        let autoIdx = 0;
        // 关键字字段前缀判定（行首编号后跟关键字:冒号 视为字段行，不切事项）
        const FIELD_KEYS = ['责任人', '工作量', '进展', '备注'];
        const blockLinesOf = (b) => b.split(/\n/);
        // 判断一个空行块是否应按行首编号切成多事项。
        // 规则：块首是"事项N："标题 → 标准格式字段行块，不切；
        //     否则若块内包含 >=2 种不同关键字段行（责任人/工作量/进展/备注）且编号从1严格递增，
        //     视为单事项的标准字段集合，不切；其余情况按行首编号切多事项。
        function shouldSplitBlock(blockLines) {
            const firstLine = (blockLines[0] || '').replace(/^\s+/, '');
            if (/^事项\s*\d+\s*[:：]/.test(firstLine)) return false;
            // 收集所有"行首编号"N）N、N."行及其关键字段类型
            const numLines = [];
            for (const raw of blockLines) {
                const ln = raw.replace(/^\s+/, '');
                const m = ln.match(/^(\d+)\s*[、.）)]\s*(\S)/);
                if (m) numLines.push({ num: parseInt(m[1]), key: keyOfFieldLine(ln) });
            }
            if (numLines.length === 0) return false;
            const keys = new Set(numLines.map(n => n.key).filter(Boolean));
            const nums = numLines.map(n => n.num);
            const sequential = nums.every((n, i) => n === i + 1);
            // 单事项标准字段集合：编号严格递增 1..n 且含 >=2 种不同关键字段
            if (keys.size >= 2 && sequential && nums[0] === 1) return false;
            return true;
        }
        function keyOfFieldLine(ln) {
            for (const k of FIELD_KEYS) {
                if (ln.match(new RegExp('^\\d*[）)]?\\s*' + k + '[:：]'))) return k;
            }
            return null;
        }
        for (const block of blocks) {
            const blockLines = blockLinesOf(block);
            const split = shouldSplitBlock(blockLines);
            const subBlocks = [];
            if (!split) {
                subBlocks.push(blockLines);
            } else {
                // 已决定按行首编号切：每遇到一个行号前缀行（含字段行）就开新事项
                // （"单事项多字段不切"的场景已被 shouldSplitBlock 排除）
                let cur = [];
                for (const rawLine of blockLines) {
                    const ln = rawLine.replace(/^\s+/, '');
                    const numMatch = ln.match(/^(\d+)\s*[、.）)]\s*\S/);
                    const isItemHead = /^事项\s*\d+\s*[:：]/.test(ln);
                    if ((numMatch || isItemHead) && cur.length) {
                        subBlocks.push(cur);
                        cur = [rawLine];
                    } else {
                        cur.push(rawLine);
                    }
                }
                if (cur.length) subBlocks.push(cur);
            }
            for (const subLines of subBlocks) {
                autoIdx++;
                let idx = autoIdx;
                let bodyLines = subLines;
                // 块首提取事项序号
                const first = subLines[0].replace(/^\s+/, '');
                const headMatch = first.match(/^事项\s*(\d+)\s*[:：]\s*/);
                if (headMatch) {
                    idx = parseInt(headMatch[1]);
                    bodyLines = [first.slice(headMatch[0].length), ...subLines.slice(1)];
                } else {
                    const numMatch = first.match(/^(\d+)\s*[、.）)]\s*/);
                    if (numMatch) {
                        idx = parseInt(numMatch[1]);
                        bodyLines = [first.slice(numMatch[0].length), ...subLines.slice(1)];
                    }
                }
                const item = { idx, name: '', owner: '', workload: null, status: 'todo', status_text: '', remark: '' };
                const nameLines = [];
                for (let line of bodyLines) {
                    line = line.replace(/^\s+/, '');
                    let matched = false;
                    // 责任人
                    let m = line.match(/^\d*[）)]?\s*责任人[:：]\s*@?(.+?)\s*[；;]?$/);
                    if (m) { item.owner = tpNormalizeOwner(m[1].trim()); matched = true; }
                    // 工作量（兼容 5人天/5天/5人/5d/5D/5day）
                    if (!matched) {
                        m = line.match(/^\d*[）)]?\s*工作量[:：]\s*(\d+(?:\.\d+)?)\s*(?:人天|人\/天|天|人|d|D|day|days)?\s*[；;]?$/);
                        if (m) { item.workload = parseFloat(m[1]); matched = true; }
                    }
                    // 进展
                    if (!matched) {
                        m = line.match(/^\d*[）)]?\s*进展[:：]\s*(.+?)\s*[；;]?$/);
                        if (m) {
                            const progRaw = m[1].trim();
                            if (progRaw === '~~已完成~~' || progRaw === '已完成') {
                                item.status = 'done'; item.status_text = '';
                            } else if (progRaw === '~~阻塞~~' || progRaw === '阻塞') {
                                item.status = 'block'; item.status_text = '';
                            } else if (progRaw === '' || progRaw === '-' || progRaw === '待办') {
                                item.status = 'todo'; item.status_text = '';
                            } else {
                                item.status = 'prog'; item.status_text = progRaw;
                            }
                            matched = true;
                        }
                    }
                    // 备注
                    if (!matched) {
                        m = line.match(/^\d*[）)]?\s*备注[:：]\s*(.+?)\s*[；;]?$/);
                        if (m) { item.remark = m[1].trim(); matched = true; }
                    }
                    // "1)xxx" 行首编号 + 描述（去掉编号前缀）
                    if (!matched) {
                        m = line.match(/^1[）)]\s*(.+?)\s*[；;]?$/);
                        if (m) {
                            nameLines.push(m[1].trim());
                            matched = true;
                        }
                    }
                    // 描述尾随工作量："工作1 1d" / "工作1 1天" / "工作1 1人天"
                    if (!matched) {
                        m = line.match(/^(.+?)\s+(\d+(?:\.\d+)?)\s*(人天|人\/天|天|人|d|D|day|days)\s*[；;]?$/);
                        if (m && item.workload === null) {
                            const namePart = m[1].trim();
                            item.workload = parseFloat(m[2]);
                            if (namePart) nameLines.push(namePart);
                            matched = true;
                        }
                    }
                    if (!matched) {
                        if (line) nameLines.push(line);
                    }
                }
                item.name = nameLines.join('\n').trim();
                out.push(item);
            }
        }
        return out;
    }
}

// 月计划整理：textarea 文本 → items → tpSerializeCardsToText → 写回
function tpFormatMpTextarea() {
    const ta = document.getElementById('tp-mp-text');
    if (!ta) return;
    const original = ta.value;
    if (!original || !original.trim()) {
        tpNotify('整理为标准格式', '内容为空，无需整理', 'warning');
        return;
    }
    try {
        const items = tpLooseParseItems(original);
        if (items.length === 0) {
            tpNotify('整理为标准格式', '未识别到事项，请用空行分隔多个事项', 'warning');
            return;
        }
        const cards = items.map(it => ({
            status: it.status || 'todo',
            status_text: it.status_text || '',
            name: it.name || '',
            owner: it.owner || '',
            workload: it.workload !== null && it.workload !== undefined ? it.workload : '',
            wrap: false
        }));
        const formatted = tpSerializeCardsToText(cards);
        if (formatted === original) {
            tpNotify('整理为标准格式', '已是标准格式', 'info');
        } else {
            ta.value = formatted;
            tpNotify('整理为标准格式', `已整理为 ${cards.length} 个事项`, 'success');
        }
    } catch (e) {
        tpNotify('整理失败', e.message, 'error');
    }
}

// 周计划整理：textarea 文本 → items → tpSerializeCardsToWeekText → 写回
function tpFormatWpTextarea() {
    const ta = document.getElementById('tp-mp-text');
    if (!ta) return;
    const original = ta.value;
    if (!original || !original.trim()) {
        tpNotify('整理为标准格式', '内容为空，无需整理', 'warning');
        return;
    }
    try {
        const items = tpLooseParseItems(original);
        if (items.length === 0) {
            tpNotify('整理为标准格式', '未识别到事项，请用空行分隔多个事项', 'warning');
            return;
        }
        const cards = items.map(it => ({
            status: it.status || 'todo',
            status_text: it.status_text || '',
            remark: it.remark || '',
            name: it.name || '',
            owner: it.owner || '',
            workload: it.workload !== null && it.workload !== undefined ? it.workload : '',
            wrap: false
        }));
        const formatted = tpSerializeCardsToWeekText(cards);
        if (formatted === original) {
            tpNotify('整理为标准格式', '已是标准格式', 'info');
        } else {
            ta.value = formatted;
            tpNotify('整理为标准格式', `已整理为 ${cards.length} 个事项`, 'success');
        }
    } catch (e) {
        tpNotify('整理失败', e.message, 'error');
    }
}

// 表格2 周计划总计划整理
function tpFormatWpWeekTextarea() {
    const ta = document.getElementById('tp-wp-week-plan-textarea');
    if (!ta) return;
    const original = ta.value;
    if (!original || !original.trim()) {
        tpNotify('整理为标准格式', '内容为空，无需整理', 'warning');
        return;
    }
    try {
        const items = tpLooseParseItems(original);
        if (items.length === 0) {
            tpNotify('整理为标准格式', '未识别到事项，请用空行分隔多个事项', 'warning');
            return;
        }
        const cards = items.map(it => ({
            status: it.status || 'todo',
            status_text: it.status_text || '',
            remark: it.remark || '',
            name: it.name || '',
            owner: it.owner || '',
            workload: it.workload !== null && it.workload !== undefined ? it.workload : '',
            wrap: false
        }));
        const formatted = tpSerializeCardsToWeekText(cards);
        if (formatted === original) {
            tpNotify('整理为标准格式', '已是标准格式', 'info');
        } else {
            ta.value = formatted;
            tpNotify('整理为标准格式', `已整理为 ${cards.length} 个事项`, 'success');
        }
    } catch (e) {
        tpNotify('整理失败', e.message, 'error');
    }
}

// 表格2 日单元格整理
function tpFormatWpCellTextarea() {
    const ta = document.getElementById('tp-wp-cell-textarea');
    if (!ta) return;
    const original = ta.value;
    if (!original || !original.trim()) {
        tpNotify('整理为标准格式', '内容为空，无需整理', 'warning');
        return;
    }
    try {
        const items = tpLooseParseItems(original);
        if (items.length === 0) {
            tpNotify('整理为标准格式', '未识别到事项，请用空行分隔多个事项', 'warning');
            return;
        }
        const cards = items.map(it => ({
            status: it.status || 'todo',
            status_text: it.status_text || '',
            remark: it.remark || '',
            name: it.name || '',
            owner: it.owner || '',
            workload: it.workload !== null && it.workload !== undefined ? it.workload : '',
            wrap: false
        }));
        const formatted = tpSerializeCardsToWeekText(cards);
        if (formatted === original) {
            tpNotify('整理为标准格式', '已是标准格式', 'info');
        } else {
            ta.value = formatted;
            tpNotify('整理为标准格式', `已整理为 ${cards.length} 个事项`, 'success');
        }
    } catch (e) {
        tpNotify('整理失败', e.message, 'error');
    }
}

// 单元格编辑模态框整理按钮：按当前编辑上下文派发到月/周整理函数
function tpFormatCellEditorTextarea() {
    if (!tpEditingCell) {
        tpNotify('整理为标准格式', '编辑器未就绪', 'warning');
        return;
    }
    // ec.weekSeq === 0 → 月计划单段格式；否则周计划双段格式
    if (tpEditingCell.weekSeq === 0) {
        tpFormatMpTextarea();
    } else {
        tpFormatWpTextarea();
    }
}

// ===== /整理为标准格式按钮 =====

// 切换 placeholder 状态
function tpTogglePlaceholderInEditor(checked) {
    if (!tpEditingCell) return;
    if (checked) {
        tpEditingCell.placeholder = '/';
    } else {
        tpEditingCell.placeholder = null;
    }
    const list = document.getElementById('tp-cell-cards-list');
    if (list) {
        list.style.opacity = checked ? '0.5' : '1';
        list.style.pointerEvents = checked ? 'none' : 'auto';
    }
}

// 提交保存
async function tpSubmitCellEditor() {
    if (!tpEditingCell) return;
    const ec = tpEditingCell;

    let collectedCards;

    // placeholder 时跳过解析，直接保存空
    const textArea = document.getElementById('tp-mp-text');
    const text = textArea ? textArea.value : '';
    try {
        if (ec.weekSeq === 0) {
            collectedCards = tpParseTextToCards(text);
        } else if (ec.placeholder === '/') {
            collectedCards = [];
        } else {
            collectedCards = tpParseWeekTextToCards(text);
        }
    } catch (e) {
        tpNotify('解析失败', e.message, 'error');
        return;
    }
    if (collectedCards.length === 0 && ec.placeholder !== '/') {
        // 空文本且未标记 placeholder：允许保存空，但提示用户确认
        if (!confirm('当前没有有效事项，确认清空吗？')) return;
    }

    // 构造 payload
    const payload = {
        row_id: ec.rowId,
        version_lock: ec.versionLock,
        cells: {
            [String(ec.month)]: {
                [String(ec.weekSeq)]: {
                    placeholder: ec.placeholder || null,
                    cards: collectedCards.map((c, i) => ({
                        seq: i,
                        status: c.status,
                        status_text: c.status_text || null,
                        remark: c.remark || null,
                        name: c.name,
                        owner: c.owner || null,
                        workload: c.workload !== '' && c.workload !== null && c.workload !== undefined ? Number(c.workload) : null,
                        wrap: c.wrap ? true : false
                    }))
                }
            }
        }
    };

    // 4. 提交
    const btn = document.getElementById('tp-cell-editor-submit-btn');
    btn.disabled = true;
    btn.textContent = '保存中...';
    try {
        const res = await fetch('/api/test-plan/cell', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const json = await res.json();
        if (res.status === 409) {
            if (confirm('数据已被他人修改，是否刷新后重试？')) {
                await tpLoadRows();
                await tpRefreshTableBody();
                tpCloseCellEditor();
            }
            return;
        }
        if (!res.ok) {
            tpNotify('保存失败', json.error || String(res.status), 'error');
            return;
        }
        // 5. 成功：刷新缓存与表格，关闭模态框
        await tpLoadRows();
        await tpRefreshTableBody();
        tpCloseCellEditor();
    } catch (e) {
        tpNotify('保存失败', e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '保存';
    }
}

// ===== 总体策略编辑模态框 =====

let tpEditingStrategy = null;  // { rowId, versionLock, version, type, feature, strategy, sort }

function renderStrategyEditorModal() {
    return `
<div class="modal tp-modal" id="tp-strategy-editor-modal" style="display:none">
  <div class="modal-content" style="max-width:640px">
    <div class="modal-header">
      <div class="modal-title" id="tp-strategy-editor-title">编辑总体策略</div>
      <button class="btn btn-secondary" onclick="tpCloseStrategyEditor()" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div class="modal-body" id="tp-strategy-editor-body"></div>
    <div class="modal-footer">
      <dfx-button onclick="tpCloseStrategyEditor()" data-kind="default" data-label="取消"></dfx-button>
      <button class="btn btn-primary" id="tp-strategy-editor-submit-btn" onclick="tpSubmitStrategyEditor()">保存</button>
    </div>
  </div>
</div>`;
}

function tpCloseStrategyEditor() {
    const modal = document.getElementById('tp-strategy-editor-modal');
    if (modal) modal.style.display = 'none';
    tpEditingStrategy = null;
}

function tpOpenStrategyEditor(rowId) {
    const row = tpRowsCache.find(r => r.id === rowId);
    if (!row) return;
    tpEditingStrategy = {
        rowId: rowId,
        versionLock: row.version_lock,
        version: row.version,
        type: row.type,
        feature: row.feature,
        strategy: row.strategy || '',
        sort: row.sort || 0
    };
    const body = document.getElementById('tp-strategy-editor-body');
    if (body) {
        body.innerHTML = `
      <div style="margin-bottom:8px;color:var(--t2);font-size:13px">
        <span>版本: <b>${tpEscapeHtml(row.version)}</b></span>
        <span style="margin-left:12px">类型: <b>${tpEscapeHtml(row.type)}</b></span>
        <span style="margin-left:12px">特性: <b>${tpEscapeHtml(row.feature)}</b></span>
      </div>
      <textarea id="tp-strategy-text" style="width:100%;min-height:200px;resize:vertical;padding:8px;font-family:inherit;font-size:13px" placeholder="可靠性基线测试+混沌故障测试+可靠性指标测试...">${tpEscapeHtml(row.strategy || '')}</textarea>
      <div style="margin-top:6px;color:var(--t2);font-size:12px">提示：支持多行文本，空内容表示清空总体策略。</div>`;
    }
    document.getElementById('tp-strategy-editor-title').textContent = `编辑总体策略 - ${row.feature}`;
    document.getElementById('tp-strategy-editor-modal').style.display = 'flex';
}

async function tpSubmitStrategyEditor() {
    if (!tpEditingStrategy) return;
    const strategy = document.getElementById('tp-strategy-text').value.trim();
    const ec = tpEditingStrategy;
    const btn = document.getElementById('tp-strategy-editor-submit-btn');
    btn.disabled = true;
    btn.textContent = '保存中...';
    try {
        const res = await fetch(`/api/test-plan/row/${ec.rowId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                year: tpCurPlanYear(),
                version: ec.version,
                type: ec.type,
                feature: ec.feature,
                strategy: strategy,
                sort: ec.sort,
                version_lock: ec.versionLock
            })
        });
        const json = await res.json();
        if (res.status === 409) {
            if (confirm('数据已被他人修改，是否刷新后重试？')) {
                await tpLoadRows();
                await tpRefreshTableBody();
                tpCloseStrategyEditor();
            }
            return;
        }
        if (!res.ok) {
            tpNotify('保存失败', json.error || String(res.status), 'error');
            return;
        }
        await tpLoadRows();
        await tpRefreshTableBody();
        tpCloseStrategyEditor();
    } catch (e) {
        tpNotify('保存失败', e.message, 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '保存';
    }
}

// ===== 刷新表格 =====
async function tpRefreshTableBody() {
    const tbody = document.getElementById('tp-tbody');
    if (!tbody) return;
    tbody.innerHTML = renderRows();
    // 单元格编辑入口由 inline onclick 触发 tpOpenCellEditor，无需 contenteditable 绑定
    Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(String).forEach(m => {
        const firstTd = tbody.querySelector(`td.month-plan[data-month="${m}"]`);
        if (firstTd) firstTd.classList.add('month-plan');
    });
    // 应用 localStorage 中保存的列宽（覆盖默认 400/200）
    document.querySelectorAll('th.month-plan-header, td.month-plan').forEach(el => {
        const m = el.dataset.month;
        const w = tpGetColWidth(m, 0, 400);
        el.style.width = w + 'px';
        el.style.maxWidth = w + 'px';
        el.style.minWidth = w + 'px';
    });
    document.querySelectorAll('th.week-header:not(.month-plan-header), td[data-week]:not(.month-plan):not([data-week="0"])').forEach(el => {
        const m = el.dataset.month;
        const wIdx = el.dataset.week;
        if (!m || wIdx === undefined) return;
        const w = tpGetColWidth(m, parseInt(wIdx), 200);
        el.style.width = w + 'px';
        el.style.maxWidth = w + 'px';
        el.style.minWidth = w + 'px';
    });
    applyTPFilters();
    // 表格渲染完成后初始化拖拽
    tpInitColResize();
}

function renderStyles() {
    return `<style>
  .tp-container .badge { display:inline-block; padding:4px 12px; background:#e6f7ff; color:#1677ff; border-radius:12px; font-size:16px; font-weight:600; margin-left:8px; }
  #page-test-plan .header { margin-bottom:14px; padding-bottom:12px; }
  #page-test-plan h1 { font-size:20px; }
  #page-test-plan .sub { font-size:12px; margin-top:2px; }
  .tp-container .filter-bar { display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:12px 16px; background:var(--surface); border:1px solid var(--bd); border-radius:8px; margin-bottom:12px; }
  .tp-container .filter-group { display:flex; align-items:center; gap:8px; }
  .tp-container .filter-group label { font-size:12px; color:var(--t2); font-weight:600; white-space:nowrap; }
  .tp-container .btn.outline.tp-pne-label { padding:0 10px; height:32px; gap:4px; user-select:none; }
  .tp-container .tp-pne-label input[type=checkbox] { width:13px; height:13px; margin:0; cursor:pointer; vertical-align:middle; accent-color:#1677ff; }
  .tp-container .filter-group select,
  .tp-container .filter-group input { padding:0 10px; border:1px solid var(--bd); border-radius:6px; font-size:12px; outline:none; background:var(--surface-solid); color:var(--t); width:90px; min-width:90px; height:32px; box-sizing:border-box; transition:border-color .15s, box-shadow .15s; }
  .tp-container .filter-group select:focus,
  .tp-container .filter-group input:focus { border-color:var(--c); box-shadow:0 0 0 3px rgba(0,212,255,0.15); }
  .tp-container .filter-group select:hover,
  .tp-container .filter-group input:hover { border-color:rgba(0,212,255,0.4); }
  .tp-container .month-select-wrapper { position:relative; display:inline-block; vertical-align:middle; width:90px; min-width:90px; }
    .tp-container .month-select-wrapper .trigger {
    display:flex; align-items:center; justify-content:space-between; gap:6px;
    padding:0 10px; border:1px solid var(--bd); border-radius:6px;
    background:var(--surface-solid); cursor:pointer; font-size:12px;
    width:100%; min-width:0; height:32px; box-sizing:border-box;
    color:var(--t); user-select:none; transition:border-color .15s;
  }
  .tp-container .month-select-wrapper .trigger:hover { border-color:#1677ff; }
  .tp-container .month-select-wrapper .trigger .arrow { font-size:10px; color:#999; margin-left:4px; transition:transform 0.2s; }
  .tp-container .month-select-wrapper .trigger .arrow.open { transform:rotate(180deg); }
  .tp-container .month-select-wrapper .placeholder { color:#999; }
  .tp-container .month-select-wrapper .value-area { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; flex:1; min-width:0; }
  .tp-container .month-select-wrapper .sel-summary { font-size:12px; color:var(--c); white-space:nowrap; }
  .tp-container .month-select-wrapper .tag {
    display:inline-block; padding:1px 6px; background:#e6f7ff; color:#1677ff;
    border-radius:3px; font-size:11px; margin:1px;
  }
  .tp-container .month-select-wrapper .dropdown {
    display:none; position:absolute; top:calc(100% + 4px); left:0;
    background:var(--surface-solid); border:1px solid var(--bd); border-radius:6px;
    padding:8px; min-width:180px; z-index:100; box-shadow:0 4px 12px var(--th-bg);
  }
  .tp-container .month-select-wrapper .dropdown.open { display:block; }
  .tp-container .month-select-wrapper .option {
    display:flex; align-items:center; gap:6px; padding:4px 4px; cursor:pointer; font-size:12px; border-radius:3px; color:var(--t);
  }
  .tp-container .month-select-wrapper .option:hover { background:rgba(0,212,255,0.08); }
  .tp-container .month-select-wrapper .cb {
    width:14px; height:14px; border:1.5px solid var(--bd); border-radius:3px; display:inline-flex; align-items:center; justify-content:center; font-size:10px; flex-shrink:0;
  }
  .tp-container .month-select-wrapper .cb.checked { background:#1677ff; border-color:#1677ff; }
  .tp-container .month-select-wrapper .cb.checked::after { content:"✓"; color:#fff; font-size:10px; line-height:1; }
  .tp-container .month-select-wrapper .divider { height:1px; background:var(--bd); margin:6px 0; }
  .tp-container .month-select-wrapper .actions { display:flex; gap:6px; justify-content:flex-end; }
  .tp-container .month-select-wrapper .actions button { padding:3px 12px; border:none; border-radius:4px; font-size:12px; cursor:pointer; }
  .tp-container .month-select-wrapper .btn-confirm { background:#1677ff; color:#fff; }
  .tp-container .month-select-wrapper .btn-clear { background:var(--surface); color:var(--t2); border:1px solid var(--bd); }
  .tp-container .btn.outline {
    padding:0 14px; height:32px; border:1px solid var(--bd); border-radius:6px;
    background:transparent; color:var(--t2); font-size:12px; cursor:pointer;
    display:inline-flex; align-items:center; justify-content:center; box-sizing:border-box;
    transition:border-color .15s, color .15s;
  }
  .tp-container .btn.outline:hover { border-color:#1677ff; color:#1677ff; }
  .tp-container .btn.primary {
    padding:0 14px; height:32px; border:1px solid #1677ff; border-radius:6px;
    background:#1677ff; color:#fff; font-size:12px; cursor:pointer;
    display:inline-flex; align-items:center; justify-content:center; box-sizing:border-box;
    transition:background .15s;
  }
  .tp-container .btn.primary:hover { background:#4096ff; }
  .tp-container .status { font-size:12px; color:var(--t2); margin-left:4px; }
  .tp-container .tp-scroll-wrap { max-height:calc(100vh - 200px); overflow:auto; border:1px solid var(--bd); border-radius:8px; }
  /* 周计划 sheet 表格不限高，避免月度计划列内容撑高时出现表格整体垂直滚动条；
     改由 .page-container 整页滚动 */
  .tp-container .tp-scroll-wrap-wp { max-height:none; overflow:visible; }
  .tp-container #tp-personal-table { table-layout:fixed; width:max-content; min-width:0; border-collapse:collapse; }
  .tp-container table { border-collapse:separate; border-spacing:0; font-size:13px; table-layout:fixed; }
  .tp-container thead th, .tp-container tbody td { box-sizing:border-box; }
  .tp-container thead th { border:1px solid var(--hover-bg-2); }
  .tp-container tbody td { border:1px solid var(--bd); }

  .tp-container thead th.fixed-col { background:var(--th-accent); color:var(--on-th-accent); position:sticky; z-index:5; min-width:80px; max-width:80px; left:0; }
  .tp-container thead th.fixed-col.fixed-col-2 { left:80px; z-index:5; min-width:72px; max-width:72px; }
  .tp-container thead th.fixed-col.fixed-col-3 { left:152px; z-index:5; min-width:100px; max-width:100px; }
  .tp-container thead th.fixed-col.fixed-col-4 { left:252px; z-index:5; min-width:260px; max-width:260px; }
  .tp-container thead th.fixed-col.tp-action-col { position:static; z-index:5; min-width:60px; max-width:60px; }
  .tp-container thead tr:first-child th { position:sticky; top:0; height:36px; }
  .tp-container thead tr:nth-child(2) th { position:sticky; top:36px; }
  .tp-container thead th { background:var(--th-accent); color:var(--on-th-accent); padding:8px 6px; text-align:center; font-weight:600; font-size:13px; border:1px solid var(--hover-bg-2); z-index:2; white-space:nowrap; position:relative; }
  .tp-container thead tr:first-child th.fixed-col { z-index:6; }
  .tp-container thead tr:nth-child(2) th.fixed-col { z-index:6; }
  /* ---- 列宽拖拽手柄 ---- */
  .tp-container .tp-col-resizer { position:absolute; top:0; right:0; width:6px; height:100%; cursor:col-resize; z-index:7; user-select:none; }
  .tp-container .tp-col-resizer:hover { background:var(--hover-bg-2); }
  .tp-container .tp-col-resizer.dragging { background:#4096ff; }
  .tp-container .tp-col-tooltip { position:fixed; background:var(--surface-2); border:1px solid var(--bd); color:var(--t); padding:2px 8px; border-radius:3px; font-size:11px; pointer-events:none; z-index:3000; white-space:nowrap; }
  .tp-container thead th.month-header { background:var(--th-accent); font-weight:600; color:var(--on-th-accent); min-width:90px; }
  .tp-container thead th.month-header .fold-btn {
    width:18px; height:18px; border-radius:50%; background:var(--hover-bg-2);
    color:#fff; cursor:pointer; border:none; font-size:11px; line-height:18px;
    padding:0; text-align:center;
  }
  .tp-container thead th.month-header .fold-btn:hover { background:var(--hover-bg-2); }
  .tp-container thead th.week-header { font-weight:normal; font-size:12px; max-width:400px; }
  .tp-container thead th.month-plan-header { background:var(--th-accent); font-weight:600; color:var(--on-th-accent); min-width:300px; width:400px; max-width:400px; }
  .tp-container thead th.month-collapsed-header { background:#d0e8ff; color:#0958d9; min-width:40px; max-width:40px; cursor:pointer; }

  .tp-container tbody td { padding:4px; text-align:left; vertical-align:middle; cursor:pointer; color:var(--t); z-index:0; }
  .tp-container tbody td.month-plan { white-space:pre-wrap; min-width:300px; width:400px; max-width:400px; }
  .tp-container tbody td.tp-placeholder { text-align:center; color:var(--t2); cursor:pointer; background:var(--surface); }
  .tp-container tbody tr:hover td { background:rgba(0,212,255,0.05); }
  .tp-container tbody tr:hover td.fixed-col,
  .tp-container tbody tr:hover td.fixed-col-2,
  .tp-container tbody tr:hover td.fixed-col-3,
  .tp-container tbody tr:hover td.fixed-col-4 { background:rgba(0,212,255,0.05); }
  .tp-container .tag-kekao { background:#e6f7ff; color:#1677ff; padding:1px 6px; border-radius:3px; font-size:12px;  text-align:center;}
  .tp-container .tag-xingneng { background:#f6ffed; color:#52c41a; padding:1px 6px; border-radius:3px; font-size:12px;  text-align:center;}
  .tp-container .tag-wending { background:#fff7e6; color:#fa8c16; padding:1px 6px; border-radius:3px; font-size:12px;  text-align:center;}
  .tp-container .tag-daqunji { background:#eaf2fa; color:#1f5c99; padding:1px 6px; border-radius:3px; font-size:12px;  text-align:center;}
  .tp-container .row-hidden { display:none; }
  .tp-container .col-hidden { display:none; }
  .tp-container col.col-hidden { display:none; }
  .tp-container .tp-strategy-edit-hint { margin-left:6px; color:var(--t2); font-size:11px; opacity:0.5; }
  .tp-container tbody tr:hover .tp-strategy-edit-hint { opacity:1; color:#1677ff; }
  /* 策略列文本:按换行符拆行,每段独立一行 */
  .tp-container .tp-strategy-cell { vertical-align:top; }
  .tp-container .tp-strategy-text { display:flex; flex-direction:column; gap:2px; }
  .tp-container .tp-strategy-text .strat-line { font-size:13px; line-height:1.55; color:var(--t); white-space:pre-wrap; word-break:break-word; }
  .tp-container .tp-strategy-text .strat-empty { color:var(--t2); font-size:11px; }
  /* 策略列拖拽手柄(冻结列专用,独立于月/周 resizer) */
  .tp-container tbody tr:hover .tp-strategy-edit-hint { opacity:1; color:#1677ff; }
  .tp-container .legend { margin-top:12px; padding:8px 12px; background:var(--surface); border-radius:4px; font-size:12px; color:var(--t2); line-height:1.6; }
  .tp-container .legend code { background:var(--bd); padding:1px 4px; border-radius:2px; font-size:11px; }

  /* ---- 月计划卡片 (方向A: 玻璃化 + 状态左光条 + 两行布局) ---- */
  /* 深色玻璃底,文字用浅色;状态色改为左侧光条+状态点,不再整卡铺浅色块 */
  .tp-container .plan-card {
    position:relative; display:block;
    padding:6px 10px 7px 14px; margin:4px 0;
    border-radius:8px; font-size:12px; line-height:1.45;
    background:var(--row-border);
    backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px);
    border:1px solid var(--hover-bg-2);
    color:var(--t);
    max-width:400px;
    overflow:hidden;
    transition:border-color .2s, transform .2s;
  }
  .tp-container .plan-card:hover { border-color:var(--c); transform:translateY(-1px); }
  /* 状态左光条 */
  .tp-container .plan-card::before { content:""; position:absolute; left:0; top:0; bottom:0; width:3px; border-radius:3px; }
  .tp-container .plan-card.done::before    { background:linear-gradient(var(--g),#059669); box-shadow:0 0 10px rgba(16,185,129,0.6); }
  .tp-container .plan-card.prog::before    { background:linear-gradient(var(--c),#3b82f6); box-shadow:0 0 10px rgba(0,212,255,0.6); }
  .tp-container .plan-card.block::before   { background:linear-gradient(var(--r),#dc2626); box-shadow:0 0 10px rgba(239,68,68,0.6); }
  .tp-container .plan-card.todo::before    { background:linear-gradient(var(--y),#d97706); box-shadow:0 0 10px rgba(245,158,11,0.5); }
  .tp-container .plan-card.neutral::before { background:var(--t2); opacity:.5; }
  .tp-container .plan-card.neutral{ background:var(--surface); border-color:var(--bd); color:var(--t); }
  /* 状态点字色 */
  .tp-container .plan-card .pc-status { font-weight:700; font-size:11px; color:var(--t2); }
  .tp-container .plan-card.done   .pc-status { color:var(--g); }
  .tp-container .plan-card.prog   .pc-status { color:var(--c); }
  .tp-container .plan-card.block  .pc-status { color:var(--r); }
  .tp-container .plan-card.todo   .pc-status { color:var(--y); }
  .tp-container .plan-card.neutral .pc-status { color:var(--t); }
  /* 主行 + 元信息行 */
  .tp-container .plan-card .pc-main { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  .tp-container .plan-card .pc-meta { display:flex; align-items:center; gap:10px; margin-top:3px; flex-wrap:wrap; }
  .tp-container .plan-card .pc-status,
  .tp-container .plan-card .pc-name,
  .tp-container .plan-card .pc-owner,
  .tp-container .plan-card .pc-workload,
  .tp-container .plan-card .pc-remark { white-space:pre-wrap; word-break:break-word; }
  .tp-container .plan-card .pc-name { color:var(--t); font-size:12px; font-weight:500; flex:1; min-width:0; }
  .tp-container .plan-card.neutral .pc-name { color:var(--t); }
  .tp-container .plan-card .pc-owner { color:var(--t2); font-size:10px; }
  .tp-container .plan-card.neutral .pc-owner { color:var(--t2); }
  .tp-container .plan-card .pc-workload { color:var(--t2); font-size:10px; }
  .tp-container .plan-card.neutral .pc-workload { color:var(--t2); }
  .tp-container .plan-card .pc-remark { color:var(--t2); font-size:10px; font-style:italic; opacity:.85; }
  .tp-container .plan-card.neutral .pc-remark { color:var(--t2); }
  .tp-container .plan-card .pc-version { color:var(--t2); font-size:10px; }
  .tp-container .plan-card .pc-type-tag { padding:0 5px; font-size:10px; line-height:1.4; border-radius:3px; }
  .tp-container .plan-card.wrap { white-space:normal; line-height:1.4; padding:6px 10px 7px 14px; max-width:none; }
  .tp-container .plan-card.wrap .pc-status { font-size:11px; }
  .tp-container .plan-card.wrap .pc-name { font-size:11px; white-space:pre-wrap; }
  .tp-container .plan-card.wrap .pc-owner { font-size:10px; }
  .tp-container .plan-card.wrap .pc-workload { font-size:10px; }
  .tp-container .plan-card.wrap .pc-remark { white-space:pre-wrap; }

  /* ---- 单元格编辑器子卡片 ---- */
  .tp-container .tp-sub-card { background:var(--surface); }
  .tp-container .tp-sub-card input, .tp-container .tp-sub-card select { background:var(--surface-solid); color:var(--t); border:1px solid var(--bd); border-radius:3px; font-size:12px; }
  .tp-container .tp-sub-card input:focus, .tp-container .tp-sub-card select:focus { border-color:#1677ff; outline:none; }

  .tp-container tbody td.fixed-col { background:var(--surface-solid); position:sticky; z-index:3; min-width:80px; max-width:80px; left:0; }
  .tp-container tbody td.fixed-col.fixed-col-2 { left:80px; z-index:3; min-width:72px; max-width:72px; text-align:center; }
  .tp-container tbody td.fixed-col.fixed-col-3 { left:152px; z-index:3; min-width:100px; max-width:100px; }
  .tp-container tbody td.fixed-col.fixed-col-4 { left:252px; z-index:3; min-width:260px; max-width:260px; }
  .tp-container tbody td.tp-action-col { position:static; z-index:0; min-width:60px; max-width:60px; background:var(--surface-solid); text-align:center; }
  .tp-container .tp-delete-btn { padding:3px 8px; border:1px solid #ffa39e; border-radius:3px; background:rgba(255,241,240,0.1); color:#ff7875; font-size:11px; cursor:pointer; }
  .tp-container .tp-delete-btn:hover { background:#fff1f0; color:#cf1322; }

  /* ---- 模态框 ---- */
  .tp-container .tp-modal { position:fixed; top:0; left:0; width:100%; height:100%; background:var(--shadow); z-index:2000; align-items:center; justify-content:center; }
  .tp-container .tp-modal .modal-content { background:var(--surface-solid); border:1px solid var(--bd); border-radius:8px; max-width:500px; width:90%; }
  .tp-container .tp-modal .modal-header { display:flex; justify-content:space-between; align-items:center; padding:12px 16px; border-bottom:1px solid var(--bd); }
  .tp-container .tp-modal .modal-title { font-size:14px; font-weight:600; color:var(--t); }
  .tp-container .tp-modal .modal-body { padding:16px; color:var(--t); font-size:13px; line-height:1.6; }
  .tp-container .tp-modal .modal-footer { padding:12px 16px; border-top:1px solid var(--bd); display:flex; justify-content:flex-end; gap:8px; }
  .tp-container .tp-modal .btn { padding:6px 16px; border-radius:4px; cursor:pointer; font-size:13px; }
  .tp-container .tp-modal .btn-secondary { background:transparent; border:1px solid var(--bd); color:var(--t2); }
  .tp-container .tp-modal .btn-primary { background:#1677ff; border:1px solid #1677ff; color:#fff; }
  .tp-container .tp-modal .btn-danger { background:#cf1322; border:1px solid #cf1322; color:#fff; }
  .tp-container .tp-modal .btn:disabled { opacity:0.5; cursor:not-allowed; }
  .tp-container .tp-modal .filter-label { display:block; font-size:12px; color:var(--t2); font-weight:600; margin-bottom:2px; }
  .tp-container .tp-modal input, .tp-container .tp-modal select, .tp-container .tp-modal textarea {
    padding:6px 10px; border:1px solid var(--bd); border-radius:4px; background:var(--surface-solid); color:var(--t); font-size:13px;
  }
</style>`;
}

// ===== 交互逻辑 =====

function tpCloseAllDropdowns() {
    ['tp-monthDropdown', 'tp-versionDropdown', 'tp-typeDropdown', 'tp-wp-monthDropdown', 'tp-wp-weekDropdown', 'tp-wp-personnelDropdown', 'tp-pp-personnelDropdown'].forEach(id => {
        document.getElementById(id)?.classList.remove('open');
    });
    ['tp-monthArrow', 'tp-versionArrow', 'tp-typeArrow', 'tp-wp-monthArrow', 'tp-wp-weekArrow', 'tp-wp-personnelArrow', 'tp-pp-personnelArrow'].forEach(id => {
        document.getElementById(id)?.classList.remove('open');
    });
}

function tpToggleDropdown(e) {
    if (e) e.stopPropagation();
    tpCloseAllDropdowns();
    document.getElementById('tp-monthDropdown').classList.toggle('open');
    document.getElementById('tp-monthArrow').classList.toggle('open');
}

function tpToggleCheck(el) {
    const val = el.dataset.value;
    const cb = document.getElementById('tp-cb-' + val);
    if (tpCurCheckedMonths().has(val)) {
        tpCurCheckedMonths().delete(val);
        cb.classList.remove('checked');
    } else {
        tpCurCheckedMonths().add(val);
        cb.classList.add('checked');
    }
}

function tpConfirmMonths() {
    tpCloseDropdown();
    tpUpdateTriggerText();
    applyTPFilters();
}

function tpClearMonths() {
    tpCurCheckedMonths().clear();
    Array.from(tpCurVisibleMonths()).forEach(m => {
        const cb = document.getElementById('tp-cb-' + m);
        if (cb) cb.classList.remove('checked');
    });
    tpUpdateTriggerText();
    applyTPFilters();
}

// ===== 版本多选 =====
function tpToggleDropdownVer(e) {
    if (e) e.stopPropagation();
    tpCloseAllDropdowns();
    document.getElementById('tp-versionDropdown').classList.toggle('open');
    document.getElementById('tp-versionArrow').classList.toggle('open');
}

function tpToggleVersionCheck(el) {
    const val = el.dataset.value;
    const cb = el.querySelector('.cb');
    if (tpFilterVersions.has(val)) {
        tpFilterVersions.delete(val);
        cb.classList.remove('checked');
    } else {
        tpFilterVersions.add(val);
        cb.classList.add('checked');
    }
}

function tpConfirmVersions() {
    document.getElementById('tp-versionDropdown').classList.remove('open');
    document.getElementById('tp-versionArrow').classList.remove('open');
    tpUpdateVersionText();
    applyTPFilters();
}

function tpClearVersions() {
    tpFilterVersions.clear();
    document.querySelectorAll('#tp-versionDropdown .cb').forEach(el => el.classList.remove('checked'));
    tpUpdateVersionText();
    applyTPFilters();
}

function tpUpdateVersionText() {
    const area = document.getElementById('tp-versionValue');
    const arr = Array.from(tpFilterVersions);
    if (arr.length === 0) {
        area.innerHTML = '<span class="placeholder">全部</span>';
    } else {
        area.innerHTML = `<span class="sel-summary">已选 ${arr.length} 项</span>`;
    }
}

// ===== 测试类型多选 =====
function tpToggleDropdownType(e) {
    if (e) e.stopPropagation();
    tpCloseAllDropdowns();
    document.getElementById('tp-typeDropdown').classList.toggle('open');
    document.getElementById('tp-typeArrow').classList.toggle('open');
}

function tpToggleTypeCheck(el) {
    const val = el.dataset.value;
    const cb = el.querySelector('.cb');
    if (tpFilterTypes.has(val)) {
        tpFilterTypes.delete(val);
        cb.classList.remove('checked');
    } else {
        tpFilterTypes.add(val);
        cb.classList.add('checked');
    }
}

function tpConfirmTypes() {
    document.getElementById('tp-typeDropdown').classList.remove('open');
    document.getElementById('tp-typeArrow').classList.remove('open');
    tpUpdateTypeText();
    applyTPFilters();
}

function tpClearTypes() {
    tpFilterTypes.clear();
    document.querySelectorAll('#tp-typeDropdown .cb').forEach(el => el.classList.remove('checked'));
    tpUpdateTypeText();
    applyTPFilters();
}

function tpUpdateTypeText() {
    const area = document.getElementById('tp-typeValue');
    const arr = Array.from(tpFilterTypes);
    if (arr.length === 0) {
        area.innerHTML = '<span class="placeholder">全部</span>';
    } else {
        area.innerHTML = `<span class="sel-summary">已选 ${arr.length} 项</span>`;
    }
}

function tpCloseDropdown() {
    tpCloseAllDropdowns();
    document.querySelectorAll('#tp-monthDropdown .option').forEach(opt => {
        const val = opt.dataset.value;
        const cb = document.getElementById('tp-cb-' + val);
        if (tpCurCheckedMonths().has(val)) cb.classList.add('checked');
        else cb.classList.remove('checked');
    });
}

function tpUpdateTriggerText() {
    const area = document.getElementById('tp-monthValue');
    const names = {1:'1月',2:'2月',3:'3月',4:'4月',5:'5月',6:'6月',7:'7月',8:'8月',9:'9月',10:'10月',11:'11月',12:'12月'};
    const arr = Array.from(tpCurCheckedMonths()).sort((a,b) => a-b);
    if (arr.length === 0) {
        area.innerHTML = '<span class="placeholder">全部</span>';
    } else {
        area.innerHTML = `<span class="sel-summary">已选 ${arr.length} 月</span>`;
    }
}

// 默认聚焦当前月：若当前月在展示月份中，则只勾选当前月（需在渲染后、applyTPFilters 前调用）
function tpFocusCurrentMonth() {
    // 清理当前 sheet 的 checkedMonths 中已不在 visibleMonths 的月份（年份切换后月份配置可能变化）
    if (tpCurCheckedMonths().size > 0) {
        const valid = new Set();
        tpCurCheckedMonths().forEach(m => { if (tpCurVisibleMonths().has(Number(m))) valid.add(String(m)); });
        if (tpCurrentSheet === 'personal') { tpPpCheckedMonths = valid; }
        else { tpDfxCheckedMonths = valid; }
    }
    // 仅在 checkedMonths 为空时聚焦当月，否则保留用户已有选择（跨 sheet/年份切换时保留月份过滤）
    if (tpCurCheckedMonths().size === 0) {
        const cur = String(new Date().getMonth() + 1);
        const newSet = new Set(tpCurVisibleMonths().has(Number(cur)) ? [cur] : []);
        if (tpCurrentSheet === 'personal') { tpPpCheckedMonths = newSet; }
        else { tpDfxCheckedMonths = newSet; }
    }
    // 同步下拉勾选状态 + 触发文字
    document.querySelectorAll('#tp-monthDropdown .option').forEach(opt => {
        const cb = document.getElementById('tp-cb-' + opt.dataset.value);
        if (cb) cb.classList.toggle('checked', tpCurCheckedMonths().has(opt.dataset.value));
    });
    tpUpdateTriggerText();
}

function tpToggleMonth(m) {
    m = String(m);
    if (tpCollapsedMonths.has(m)) tpCollapsedMonths.delete(m);
    else tpCollapsedMonths.add(m);
    applyTPFilters();
}

function tpExpandAll() { tpCollapsedMonths.clear(); applyTPFilters(); }
function tpCollapseAll() {
    Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(String).forEach(m => tpCollapsedMonths.add(m));
    applyTPFilters();
}

// "计划非空"勾选切换：开启后隐藏月度计划为空的记录
function tpTogglePlanNotEmpty() {
    tpDfxPlanNotEmpty = document.getElementById('tp-f-plan-not-empty').checked;
    applyTPFilters();
}

/**
 * 整页重渲染后重绑筛选栏：绑特性输入事件 + 回填年份/月份/版本/类型勾选态与 trigger 文案
 * （重渲染会替换筛选栏 DOM，旧节点上的监听随之失效；用 dataset 标记避免同一节点重复绑定）
 */
function rebindTestPlanFilters() {
    // 特性输入框：重绑 input 事件
    const featureEl = document.getElementById('tp-f-feature');
    if (featureEl && featureEl.dataset.tpFilterBound !== '1') {
        featureEl.dataset.tpFilterBound = '1';
        featureEl.addEventListener('input', applyTPFilters);
    }
    // 年份下拉
    const yearEl = document.getElementById('tp-f-year');
    if (yearEl) yearEl.value = String(tpCurPlanYear());
    // 月份勾选态 + trigger 文案（只同步已有选择，不改变选择）
    if (document.getElementById('tp-monthDropdown')) {
        document.querySelectorAll('#tp-monthDropdown .option').forEach(opt => {
            const cb = document.getElementById('tp-cb-' + opt.dataset.value);
            if (cb) cb.classList.toggle('checked', tpCurCheckedMonths().has(opt.dataset.value));
        });
        tpUpdateTriggerText();
    }
    // 版本勾选态 + trigger 文案
    if (document.getElementById('tp-versionDropdown')) {
        document.querySelectorAll('#tp-versionDropdown .option').forEach(opt => {
            const cb = opt.querySelector('.cb');
            if (cb) cb.classList.toggle('checked', tpFilterVersions.has(opt.dataset.value));
        });
        tpUpdateVersionText();
    }
    // 测试类型勾选态 + trigger 文案
    if (document.getElementById('tp-typeDropdown')) {
        document.querySelectorAll('#tp-typeDropdown .option').forEach(opt => {
            const cb = opt.querySelector('.cb');
            if (cb) cb.classList.toggle('checked', tpFilterTypes.has(opt.dataset.value));
        });
        tpUpdateTypeText();
    }
}

function applyTPFilters() {
    if (tpCurrentSheet === 'personal') {
        applyTPFiltersPersonal();
        return;
    }
    if (tpCurrentSheet === 'weekly') {
        // weekly sheet 无筛选器，直接返回
        return;
    }
    const tbody = document.getElementById('tp-tbody');
    if (!tbody) return;

    // 同步"计划非空"勾选框状态到内部开关（跨重渲染保持一致）
    const pneCb = document.getElementById('tp-f-plan-not-empty');
    if (pneCb) tpDfxPlanNotEmpty = pneCb.checked;

    const feature = document.getElementById('tp-f-feature').value.trim().toLowerCase();

    // 月计划为空则藏行的判定范围 = 勾选月份（未勾选=全部可见月）；与 renderRows 保持一致
    const checked = tpCurCheckedMonths();
    const decisionMonths = checked.size > 0
        ? Array.from(checked).map(Number)
        : Array.from(tpCurVisibleMonths()).map(Number);
    const dfxRowById = new Map((tpRowsCache || []).map(r => [r.id, r]));

    // 行过滤（版本/类型多选，空 Set = 全部）+ 决策月全空则整行隐藏
    let visibleRows = 0;
    tbody.querySelectorAll('tr').forEach(tr => {
        const t = tr.dataset.type || '';
        const v = tr.dataset.version || '';
        const f = (tr.dataset.feature || '').toLowerCase();
        const typeOk = tpFilterTypes.size === 0 || tpFilterTypes.has(t);
        const verOk = tpFilterVersions.size === 0 || tpFilterVersions.has(v);
        const featOk = !feature || f.includes(feature);
        const cacheRow = dfxRowById.get(Number(tr.dataset.rowId));
        const planOk = !tpDfxPlanNotEmpty || !cacheRow || decisionMonths.some(m => !tpIsMonthPlanEmpty(cacheRow, m));
        const ok = typeOk && verOk && featOk && planOk;
        tr.classList.toggle('row-hidden', !ok);
        if (ok) visibleRows++;
    });

    // 列过滤 + 折叠组合
    const allMonths = Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(String);
    const monthSelected = tpCurCheckedMonths().size > 0;

    const table = document.getElementById('tp-plan-table');

    allMonths.forEach(m => {
        const isCollapsed = tpCollapsedMonths.has(m);
        const isMonthVisible = !monthSelected || tpCurCheckedMonths().has(m);

        table.querySelectorAll(`th.month-header[data-month="${m}"]`).forEach(th => {
            th.classList.toggle('col-hidden', !isMonthVisible);
            if (isMonthVisible) th.setAttribute('colspan', isCollapsed ? '1' : th.dataset.colspan);
        });
        table.querySelectorAll(`th.week-header[data-month="${m}"]`).forEach(th => {
            const isMonthPlan = th.classList.contains('month-plan-header');
            // 折叠时只隐藏周列 th（非 month-plan-header），保留"月计划"标题可见
            const hidden = !isMonthVisible || (isCollapsed && !isMonthPlan);
            th.classList.toggle('col-hidden', hidden);
        });
        tbody.querySelectorAll(`td[data-month="${m}"]`).forEach(td => {
            const isMonthPlan = td.classList.contains('month-plan');
            const hidden = !isMonthVisible || (isCollapsed && !isMonthPlan);
            td.classList.toggle('col-hidden', hidden);
        });
        // 折叠时给该月份的周列 col 加 col-hidden（display:none）
        // 月计划 col（data-week="0"）不隐藏，周列 col（data-week > 0）在折叠时隐藏
        table.querySelectorAll(`col[data-month="${m}"][data-week]`).forEach(col => {
            const week = parseInt(col.dataset.week);
            const isWeekCol = week > 0;
            const hidden = !isMonthVisible || (isCollapsed && isWeekCol);
            col.classList.toggle('col-hidden', hidden);
        });        table.querySelectorAll(`th.month-header[data-month="${m}"] .fold-btn`).forEach(btn => btn.textContent = isCollapsed ? '+' : '−');
    });

    // 折叠/展开切换后重新放置 resizer
    tpRefreshResizers();

    // 状态栏
    const monthDesc = tpCurCheckedMonths().size === 0 ? '全部月份' : `显示 ${tpCurCheckedMonths().size} 个月`;
    const collapsedDesc = tpCollapsedMonths.size === 0 ? '' : ` / 折叠 ${tpCollapsedMonths.size} 个月`;
    const statusEl = document.getElementById('tp-status');
    if (statusEl) statusEl.textContent = `匹配 ${visibleRows} 行 / ${monthDesc}${collapsedDesc}`;

    // 动态表格宽度
    adjustTPTableWidth();
}

/** Personal sheet 的列过滤（根据 tpCurCheckedMonths() 隐藏未选月份的列） */
function applyTPFiltersPersonal() {
    const table = document.getElementById('tp-personal-table');
    if (!table) return;
    const allMonths = Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(String);
    const monthSelected = tpCurCheckedMonths().size > 0;
    allMonths.forEach(m => {
        const isMonthVisible = !monthSelected || tpCurCheckedMonths().has(m);
        table.querySelectorAll(`th.month-header[data-month="${m}"]`).forEach(th => {
            th.classList.toggle('col-hidden', !isMonthVisible);
            // 同步 inline display：renderPersonalTable 生成时按当时勾选状态打了 inline display:none，
            // 此后用户改月份勾选时只切 class 无法覆盖 inline style，需显式重置 inline display。
            th.style.display = isMonthVisible ? '' : 'none';
        });
        table.querySelectorAll(`td.pp-content-cell[data-month="${m}"]`).forEach(td => {
            td.classList.toggle('col-hidden', !isMonthVisible);
            td.style.display = isMonthVisible ? '' : 'none';
        });
        table.querySelectorAll(`col[data-month="${m}"]`).forEach(col => {
            col.classList.toggle('col-hidden', !isMonthVisible);
        });
    });
    // 更新状态栏（如果有 tp-status 元素）
    const monthDesc = tpCurCheckedMonths().size === 0 ? '全部月份' : `显示 ${tpCurCheckedMonths().size} 个月`;
    const statusEl = document.getElementById('tp-status');
    if (statusEl) statusEl.textContent = `共 ${tpPersonalRowsCache.length} 人 / ${monthDesc}`;
}

function adjustTPTableWidth() {
    const FIXED_COLS_WIDTH = 80 + 72 + 100 + 120 + 60;  // 加操作列 60
    const MONTH_PLAN_WIDTH = 400;
    const WEEK_WIDTH = 200;
    const allMonths = Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(String);
    const monthSelected = tpCurCheckedMonths().size > 0;

    let visibleWidth = FIXED_COLS_WIDTH;
    allMonths.forEach(m => {
        const isMonthVisible = !monthSelected || tpCurCheckedMonths().has(m);
        if (!isMonthVisible) return;
        const isCollapsed = tpCollapsedMonths.has(m);
        if (isCollapsed) {
            visibleWidth += tpGetColWidth(m, 0, MONTH_PLAN_WIDTH);
        } else {
            visibleWidth += tpGetColWidth(m, 0, MONTH_PLAN_WIDTH);
            for (let i = 1; i <= tpWeeksCount(m); i++) {
                visibleWidth += tpGetColWidth(m, i, WEEK_WIDTH);
            }
        }
    });

    const table = document.getElementById('tp-plan-table');
    if (table) {
        table.style.minWidth = visibleWidth + 'px';
    }
}

// ===== 列宽拖拽 =====
const TP_COL_WIDTH_KEY = 'tp-col-widths-v1';

// 读取 localStorage 中所有列宽
function tpLoadColWidths() {
    try {
        const raw = localStorage.getItem(TP_COL_WIDTH_KEY);
        if (!raw) return {};
        return JSON.parse(raw) || {};
    } catch (_) { return {}; }
}

// 读取单列宽度（带默认值兜底）
function tpGetColWidth(month, week, defaultWidth) {
    const map = tpLoadColWidths();
    const key = `${month}-${week}`;
    const v = map[key];
    if (v === undefined || v === null || isNaN(v)) return defaultWidth;
    return Math.max(100, Math.min(800, Number(v)));
}

// 保存单列宽度
function tpSaveColWidth(month, week, width) {
    const map = tpLoadColWidths();
    map[`${month}-${week}`] = Math.max(100, Math.min(800, Math.round(width)));
    try { localStorage.setItem(TP_COL_WIDTH_KEY, JSON.stringify(map)); } catch (_) {}
}

// 初始化列宽拖拽（在表格渲染后调用）
function tpInitColResize() {
    const table = document.getElementById('tp-plan-table');
    if (!table) return;
    tpRefreshResizers();
}

// 根据 th 可见性重新挂载 resizer 到可见的 th 上
// 折叠后 month-plan-header th 被隐藏，resizer 失效；这里把它迁到 month-header th
function tpRefreshResizers() {
    const table = document.getElementById('tp-plan-table');
    if (!table) return;
    Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(String).forEach(m => {
        const mpTh = table.querySelector(`th.month-plan-header[data-month="${m}"]`);
        const monthTh = table.querySelector(`th.month-header[data-month="${m}"]`);
        if (!mpTh || !monthTh) return;
        const isCollapsed = tpCollapsedMonths.has(m);
        const targetTh = isCollapsed ? monthTh : mpTh;
        // 把 resizer 移到当前可见的 th
        let resizer = targetTh.querySelector('.tp-col-resizer');
        if (!resizer) {
            // 从原 th 拿过来或新建
            const oldResizer = mpTh.querySelector('.tp-col-resizer') || monthTh.querySelector('.tp-col-resizer');
            if (oldResizer) {
                resizer = oldResizer;
            } else {
                resizer = document.createElement('span');
                resizer.className = 'tp-col-resizer';
                resizer.dataset.month = m;
                resizer.dataset.week = '0';
            }
            if (resizer.parentElement !== targetTh) {
                targetTh.appendChild(resizer);
            }
        }
        // 确保 bound
        if (!resizer._tpBound) {
            resizer._tpBound = true;
            resizer.addEventListener('mousedown', tpColResizeMouseDown);
        }
    });
    // 周列 resizer：仅当未折叠时绑定
    table.querySelectorAll('.tp-col-resizer[data-week]:not([data-week="0"])').forEach(r => {
        if (!r._tpBound) {
            r._tpBound = true;
            r.addEventListener('mousedown', tpColResizeMouseDown);
        }
    });
}

function tpColResizeMouseDown(e) {
    e.preventDefault();
    e.stopPropagation();
    const resizer = e.currentTarget;
    const month = resizer.dataset.month;
    const week = parseInt(resizer.dataset.week);
    const startX = e.clientX;
    const col = document.querySelector(`col[data-month="${month}"][data-week="${week}"]`);
    if (!col) return;
    const startWidth = col.getBoundingClientRect().width || tpGetColWidth(month, week, 400);

    resizer.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    let lastWidth = startWidth;  // 上一帧宽度，用于计算 table.minWidth 的增量

    // tooltip
    const tooltip = document.createElement('div');
    tooltip.className = 'tp-col-tooltip';
    tooltip.textContent = `${startWidth}px`;
    document.body.appendChild(tooltip);

    function onMove(ev) {
        const delta = ev.clientX - startX;
        const newWidth = Math.max(100, Math.min(800, startWidth + delta));
        col.style.width = newWidth + 'px';
        col.style.minWidth = newWidth + 'px';
        col.style.maxWidth = newWidth + 'px';
        // 同步更新对应 th/td 的 width，让 table-layout:fixed 下的实际渲染宽度跟随
        document.querySelectorAll(`th[data-month="${month}"][data-week="${week}"], td[data-month="${month}"][data-week="${week}"]`).forEach(el => {
            el.style.width = newWidth + 'px';
            el.style.maxWidth = newWidth + 'px';
            el.style.minWidth = newWidth + 'px';
        });
        tooltip.textContent = `${Math.round(newWidth)}px`;
        tooltip.style.left = (ev.clientX + 10) + 'px';
        tooltip.style.top = (ev.clientY + 10) + 'px';
        // 同步 table.minWidth，让 col 的新宽度生效（避免被 table 整体宽度压缩）
        const table = document.getElementById('tp-plan-table');
        if (table) {
            const curMin = parseInt(table.style.minWidth) || 0;
            const deltaMin = newWidth - lastWidth;
            table.style.minWidth = (curMin + deltaMin) + 'px';
        }
        lastWidth = newWidth;
    }
    function onUp(ev) {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        document.removeEventListener('keydown', onKey);
        resizer.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        const finalWidth = col.getBoundingClientRect().width;
        tpSaveColWidth(month, week, finalWidth);
        if (tooltip.parentNode) tooltip.parentNode.removeChild(tooltip);
        _tpActiveDrag = null;
    }
    // ESC 兜底：拖拽中按 ESC 强制终止，避免 mouseup 异常未触发导致监听器泄漏
    function onKey(ev) {
        if (ev.key === 'Escape') {
            onUp(ev);
        }
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('keydown', onKey);
    _tpActiveDrag = { onMove, onUp, onKey, resizer, tooltip };
}

async function tpResetAll() {
    // Personal sheet：清空月份勾选 + 年份回到默认
    if (tpCurrentSheet === 'personal') {
        tpCurCheckedMonths().clear();
        const defaultYear = new Date().getFullYear();
        if (tpCurPlanYear() !== defaultYear) {
            const yearSel = document.getElementById('tp-f-year');
            if (yearSel && Array.from(yearSel.options).some(o => o.value === String(defaultYear))) {
                await tpSwitchYear(defaultYear);
                return; // tpSwitchYear 会触发整页重渲染，重渲染后 filter 会重新 apply
            }
        }
        // 同步月份下拉勾选态
        document.querySelectorAll('#tp-monthDropdown .cb').forEach(el => el.classList.remove('checked'));
        tpUpdateTriggerText();
        tpFocusCurrentMonth();
        applyTPFilters();
        return;
    }

    // DFX sheet：清空所有筛选状态（含月份勾选）
    tpFilterVersions.clear();
    tpFilterTypes.clear();
    tpCollapsedMonths.clear();
    tpDfxCheckedMonths.clear();
    document.getElementById('tp-f-feature').value = '';
    // 重置"计划非空"勾选为默认未勾选
    tpDfxPlanNotEmpty = false;
    const pneCb = document.getElementById('tp-f-plan-not-empty');
    if (pneCb) pneCb.checked = false;

    // 年份下拉：切回默认(当前年)。tpSwitchYear 为异步整页重渲染，仅在非默认年时触发
    const defaultYear = new Date().getFullYear();
    if (tpCurPlanYear() !== defaultYear) {
        const yearSel = document.getElementById('tp-f-year');
        if (yearSel && Array.from(yearSel.options).some(o => o.value === String(defaultYear))) {
            await tpSwitchYear(defaultYear);
        }
    }

    // 重渲染后 DOM 为全新，重新同步各下拉清空态
    document.querySelectorAll('#tp-versionDropdown .cb, #tp-typeDropdown .cb').forEach(el => el.classList.remove('checked'));
    tpUpdateVersionText();
    tpUpdateTypeText();
    tpFocusCurrentMonth();
    applyTPFilters();
}

/**
 * 导出当前筛选条件下的测试计划为 CSV
 * 复用后端 /api/test-plan/export，由浏览器直接触发下载
 */
// ===== 批量导入弹窗(选择透视表 xls, 按页面格式预览后导入) =====
function renderImportModal() {
    return `
<div class="modal tp-modal" id="tp-import-modal" style="display:none">
  <div class="modal-content" style="max-width:880px">
    <div class="modal-header">
      <div class="modal-title">批量导入测试计划</div>
      <button class="btn btn-secondary" onclick="tpCloseImportModal()" style="padding:4px 10px" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div class="modal-body">
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
        <div class="filter-group">
          <label>年份：</label>
          <select id="tp-import-year" style="width:110px">
            <option value="2024">2024</option>
            <option value="2025">2025</option>
            <option value="2026" selected>2026</option>
            <option value="2027">2027</option>
            <option value="2028">2028</option>
          </select>
        </div>
        <div class="filter-group">
          <label>导入模式：</label>
          <select id="tp-import-mode" style="width:140px">
            <option value="merge">智能合并（按版本+类型+特性匹配）</option>
            <option value="replace">替换（清空该年重灌）</option>
          </select>
        </div>
        <button class="btn outline" onclick="tpDownloadImportTemplate()" style="height:34px;padding:0 16px">下载模板</button>
        <label class="btn outline" style="height:34px;padding:0 16px;cursor:pointer;display:inline-flex;align-items:center">
          选择文件
          <input type="file" accept=".csv,.xls,text/csv,application/vnd.ms-excel" style="display:none" onchange="tpImportFileSelected(this)">
        </label>
      </div>
      <div style="color:var(--t2);font-size:12px;margin-bottom:6px">「下载模板」为透视表 xls，与页面表格格式一致（版本×类型×特性 每行一行，每月含月计划+各周）。选择文件后将按透视表格式实时预览，确认后点击「确认导入」入库。</div>
      <div id="tp-import-errors" style="margin-bottom:8px"></div>
      <div id="tp-import-preview" style="margin-top:4px"></div>
    </div>
    <div class="modal-footer">
      <span id="tp-import-status" style="font-size:12px;color:var(--t2);margin-right:auto"></span>
      <button class="btn btn-secondary" id="tp-import-fullscreen-btn" onclick="tpOpenImportPreviewFullscreen()" style="display:none">⛶ 全屏预览</button>
      <dfx-button onclick="tpCloseImportModal()" data-kind="default" data-label="取消"></dfx-button>
      <button class="btn btn-primary" id="tp-import-submit" onclick="tpSubmitImport()" disabled>确认导入</button>
    </div>
  </div>
</div>`;
}

function tpOpenImportModal() {
    const modal = document.getElementById('tp-import-modal');
    if (!modal) return;
    tpImportPivotData = null;
    // 默认填当前年份
    const ySel = document.getElementById('tp-import-year');
    if (ySel) ySel.value = String(tpCurPlanYear());
    document.getElementById('tp-import-preview').innerHTML = '';
    document.getElementById('tp-import-status').textContent = '';
    const errorsEl = document.getElementById('tp-import-errors');
    if (errorsEl) errorsEl.innerHTML = '';
    const btn = document.getElementById('tp-import-submit');
    btn.textContent = '确认导入';
    btn.disabled = true;
    const fsBtn = document.getElementById('tp-import-fullscreen-btn');
    if (fsBtn) fsBtn.style.display = 'none';
    modal.style.display = 'flex';
}

function tpCloseImportModal() {
    const modal = document.getElementById('tp-import-modal');
    if (modal) modal.style.display = 'none';
}

function tpImportFileSelected(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    const previewEl = document.getElementById('tp-import-preview');
    const statusEl = document.getElementById('tp-import-status');
    const errorsEl = document.getElementById('tp-import-errors');
    const btn = document.getElementById('tp-import-submit');

    // 导入前清空旧状态
    tpImportPivotData = null;
    previewEl.innerHTML = '';
    statusEl.textContent = '';
    btn.disabled = true;

    const reader = new FileReader();
    reader.onload = function(e) {
        const buf = e.target.result;
        // 先探测是否为标准 HTML 伪 xls(含 <table>); 探测只需前 4096 字节, 解析须用全文
        const fullText = typeof buf === 'string' ? buf : new TextDecoder('utf-8').decode(buf);
        const probeText = fullText.slice(0, 4096);
        const standardHtml = /<table[\s>]/i.test(probeText);

        if (!standardHtml && tpIsBinaryExcel(file, buf)) {
            // 真实二进制 .xls/.xlsx → 走后端转换(避免"未检测到表格结构")
            tpImportBinaryExcel(file, previewEl, statusEl, errorsEl, btn);
            return;
        }
        if (standardHtml) {
            // 标准 HTML 伪 xls → 直接走原有解析(不重新生成), 保留原始结构与字段
            const parsed = tpParsePivotXls(fullText);
            if (!parsed || !parsed.rows.length) {
                const errs = (parsed && parsed.errors && parsed.errors.length) ? parsed.errors : ['无法解析该透视表 xls，请使用「下载模板」的模板格式'];
                tpRenderImportErrors(errorsEl, errs.map(msg => ({ msg })));
                return;
            }
            const valErrors = tpValidatePivotData(parsed);
            if (Object.keys(valErrors).length > 0) {
                tpRenderImportErrors(errorsEl, Object.keys(valErrors).map(msg => ({ msg })));
                return;
            }
            tpImportPivotData = parsed;
            if (errorsEl) errorsEl.innerHTML = '';
            tpRenderImportPreview(parsed);
            return;
        }
        // 既非标准 HTML 也非二进制 Excel
        tpRenderImportErrors(errorsEl, [{ msg: '未识别到有效表格：请使用「下载模板」下载的模板，或以 .xls/.xlsx 格式导入；不要将模板另存为无表格结构的文件', raw: true }]);
    };
    // 用 ArrayBuffer 读取，既能检测二进制又能正常解析文本
    reader.readAsArrayBuffer(file);
    input.value = '';
}

// 判断是否为真实二进制 Excel(.xls OLE2 / .xlsx zip) 而非 HTML 伪 xls
// buf 为 ArrayBuffer
function tpIsBinaryExcel(file, buf) {
    const name = (file && file.name || '').toLowerCase();
    if (name.endsWith('.xlsx')) return true;
    if (name.endsWith('.xls')) {
        // OLE2 复合文档魔数: D0 CF 11 E0 A1 B1 1A E1
        if (buf && buf.byteLength >= 8) {
            const u = new Uint8Array(buf, 0, 8);
            const magic = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
            if (magic.every((b, i) => u[i] === b)) return true;
        }
    }
    return false;
}

// 二进制 Excel: 上传后端转 HTML 后复用 tpParsePivotXls
async function tpImportBinaryExcel(file, previewEl, statusEl, errorsEl, btn) {
    if (statusEl) statusEl.textContent = '正在转换 Excel 文件…';
    try {
        const fd = new FormData();
        fd.append('file', file);
        const res = await fetch('/api/test-plan/import-excel', { method: 'POST', body: fd });
        let data = null;
        try { data = await res.json(); } catch (_) {}
        if (!res.ok || !data || data.code !== 0 || !data.data || !data.data.html) {
            tpRenderImportErrors(errorsEl, [{ msg: (data && data.msg) || 'Excel 转换失败，请使用「下载模板」的模板格式' }]);
            return;
        }
        const parsed = tpParsePivotXls(data.data.html);
        if (!parsed || !parsed.rows.length) {
            const errs = (parsed && parsed.errors && parsed.errors.length) ? parsed.errors : ['未识别到表格内容，请使用「下载模板」的模板格式'];
            tpRenderImportErrors(errorsEl, errs.map(msg => ({ msg })));
            return;
        }
        const valErrors = tpValidatePivotData(parsed);
        if (Object.keys(valErrors).length > 0) {
            tpRenderImportErrors(errorsEl, Object.keys(valErrors).map(msg => ({ msg })));
            return;
        }
        tpImportPivotData = parsed;
        if (errorsEl) errorsEl.innerHTML = '';
        if (statusEl) statusEl.innerHTML = '';
        tpRenderImportPreview(parsed);
    } catch (err) {
        tpRenderImportErrors(errorsEl, [{ msg: 'Excel 上传失败：' + (err && err.message || '网络错误') }]);
    }
}

// 渲染导入错误列表: 默认展开前 5 条, 超出折叠为"…还有 N 条"
function tpRenderImportErrors(errorsEl, errs) {
    if (!errorsEl) return;
    const fsBtn = document.getElementById('tp-import-fullscreen-btn');
    if (fsBtn) fsBtn.style.display = 'none';
    const list = errs.map(x => x.msg);
    if (!list.length) { errorsEl.innerHTML = ''; return; }
    const show = list.slice(0, 5);
    const more = list.length - show.length;
    errorsEl.innerHTML =
        '<div style="padding:10px 12px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:6px;font-size:12px;color:var(--r)">'
        + '<div style="font-weight:600;margin-bottom:6px">共 ' + list.length + ' 处格式错误，请按提示修正后重新选择文件：</div>'
        + show.map(msg => '<div style="padding:2px 0">· ' + tpEscapeHtml(msg) + '</div>').join('')
        + (more > 0
            ? '<div style="margin-top:6px;color:var(--t2);cursor:pointer" onclick="this.parentElement.nextElementSibling.style.display=this.parentElement.nextElementSibling.style.display===\'block\'?\'none\':\'block\'">… 还有 ' + more + ' 条（点击查看全部）</div>'
            : '')
        + '</div>'
        + (more > 0
            ? '<div style="display:none">' + list.slice(5).map(msg => '<div style="padding:2px 0;color:var(--r);font-size:12px">· ' + tpEscapeHtml(msg) + '</div>').join('') + '</div>'
            : '');
}

// 汇总所有出现过的月份, 按序展示
function tpComputePreviewMonths(parsed) {
    const monthSet = new Set();
    for (const r of parsed.rows) {
        Object.keys((r && r.cells) || {}).forEach(m => monthSet.add(String(m)));
    }
    const months = Array.from(monthSet).map(Number).sort((a, b) => a - b);
    if (!months.length) months.push(6); // 兜底(模板默认月份)
    return months;
}

// 构建预览表格 HTML; isFullscreen 时放大字号/内边距便于全屏查看
function tpBuildPreviewTableHtml(parsed, isFullscreen) {
    const year = parseInt(document.getElementById('tp-import-year').value);
    const months = tpComputePreviewMonths(parsed);
    const fs = !!isFullscreen;
    const wrapStyle = fs
        ? 'max-height:none;height:100%;overflow:auto;border:1px solid var(--bd);border-radius:8px'
        : 'max-height:420px;overflow:auto;border:1px solid var(--bd);border-radius:8px';
    const fz = fs ? 'font-size:14px' : 'font-size:13px';
    const thPad = fs ? 'padding:10px 8px' : 'padding:8px 6px';
    const bdCell = fs ? 'padding:7px 8px' : 'padding:4px';

    let html = `<div class="tp-scroll-wrap" style="${wrapStyle}">`;
    html += `<table style="border-collapse:separate;border-spacing:0;${fz};table-layout:fixed;width:max-content">`;
    html += '<thead>';
    html += '<tr>'
        + `<th class="th" rowspan="2" style="border:1px solid var(--hover-bg-2);${thPad};background:var(--th-accent);color:var(--on-th-accent);min-width:80px;max-width:80px">版本</th>`
        + `<th class="th" rowspan="2" style="border:1px solid var(--hover-bg-2);${thPad};background:var(--th-accent);color:var(--on-th-accent);min-width:72px;max-width:72px">类型</th>`
        + `<th class="th" rowspan="2" style="border:1px solid var(--hover-bg-2);${thPad};background:var(--th-accent);color:var(--on-th-accent);min-width:100px;max-width:100px">特性</th>`
        + `<th class="th" rowspan="2" style="border:1px solid var(--hover-bg-2);${thPad};background:var(--th-accent);color:var(--on-th-accent);min-width:260px;max-width:260px">总体策略</th>`;
    for (const m of months) {
        const wc = computeWeeksOfMonth(year, m).length;
        html += `<th colspan="${wc + 1}" style="border:1px solid var(--hover-bg-2);${thPad};background:var(--th-accent);color:var(--on-th-accent);min-width:90px">${m}月份计划</th>`;
    }
    html += '</tr><tr>';
    for (const m of months) {
        const weeks = computeWeeksOfMonth(year, m);
        html += `<th style="border:1px solid var(--hover-bg-2);${thPad};background:var(--th-accent);color:var(--on-th-accent);min-width:400px;max-width:400px">月计划</th>`;
        for (const w of weeks) {
            html += `<th style="border:1px solid var(--hover-bg-2);${thPad};background:var(--th-accent);color:var(--on-th-accent);min-width:200px;max-width:200px;font-weight:normal;font-size:12px">第${w.seq}周<br>${w.label}</th>`;
        }
    }
    html += '</tr></thead><tbody>';
    for (const r of parsed.rows) {
        html += '<tr>';
        html += `<td style="border:1px solid var(--bd);${bdCell};text-align:center">${tpEscapeHtml(r.version || '')}</td>`;
        html += `<td style="border:1px solid var(--bd);${bdCell};text-align:center">${tpEscapeHtml(r.type || '')}</td>`;
        html += `<td style="border:1px solid var(--bd);${bdCell};text-align:left">${tpEscapeHtml(r.feature || '')}</td>`;
        html += `<td style="border:1px solid var(--bd);${bdCell};text-align:left;vertical-align:top"><div class="tp-strategy-text">${tpRenderStrategyLines(r.strategy)}</div></td>`;
        for (const m of months) {
            const mCells = (r.cells || {})[String(m)] || {};
            html += `<td style="border:1px solid var(--bd);${bdCell};vertical-align:top;text-align:left">` + tpRenderImportCells(mCells['0']) + '</td>';
            const weeks = computeWeeksOfMonth(year, m);
            for (const w of weeks) {
                html += `<td style="border:1px solid var(--bd);${bdCell};vertical-align:top;text-align:left">` + tpRenderImportCells(mCells[String(w.seq)]) + '</td>';
            }
        }
        html += '</tr>';
    }
    html += '</tbody></table></div>';
    return html;
}

// 渲染导入预览: 复用页面主表的透视表格式(固定列 + 每月月计划/各周), 卡片用 renderCard
function tpRenderImportPreview(parsed) {
    const previewEl = document.getElementById('tp-import-preview');
    const statusEl = document.getElementById('tp-import-status');
    const btn = document.getElementById('tp-import-submit');
    if (!parsed || !parsed.rows || !parsed.rows.length) {
        previewEl.innerHTML = '';
        statusEl.textContent = '';
        btn.disabled = true;
        return;
    }
    previewEl.innerHTML = tpBuildPreviewTableHtml(parsed, false);

    // 统计
    let cardCount = 0;
    for (const r of parsed.rows) {
        for (const mk of Object.keys((r.cells) || {})) {
            for (const wk of Object.keys(r.cells[mk])) cardCount += (r.cells[mk][wk] || []).length;
        }
    }
    window.__tpImportParsed = parsed;
    const fsBtn = document.getElementById('tp-import-fullscreen-btn');
    if (fsBtn) fsBtn.style.display = 'inline-flex';
    statusEl.textContent = `共 ${parsed.rows.length} 行、${cardCount} 张卡片, 点击下方按钮执行导入`;
    btn.disabled = false;
    btn.textContent = '确认导入';
}

// 全屏预览: 固定定位铺满视口, 大字号渲染, 关闭按钮还原
function tpOpenImportPreviewFullscreen() {
    const parsed = window.__tpImportParsed;
    if (!parsed || !document.getElementById('tp-import-year')) return;
    const existing = document.getElementById('tp-import-fullscreen');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'tp-import-fullscreen';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:3000;padding:14px 18px;display:flex;flex-direction:column;background:var(--bg, #ffffff)';
    overlay.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;flex-shrink:0">
            <span style="font-weight:600;font-size:15px">导入预览（全屏）</span>
            <button type="button" class="btn btn-secondary" onclick="tpCloseImportPreviewFullscreen()">关闭</button>
        </div>
        <div style="flex:1;min-height:0;overflow:hidden">${tpBuildPreviewTableHtml(parsed, true)}</div>
    `;
    document.body.appendChild(overlay);
}

function tpCloseImportPreviewFullscreen() {
    const el = document.getElementById('tp-import-fullscreen');
    if (el) el.remove();
}

// 渲染某月某周单元格内的卡片列表
function tpRenderImportCells(cards) {
    if (!cards || !cards.length) return '<span style="color:var(--t2);font-size:11px">/</span>';
    return cards.map(c => renderCard(c)).join('');
}

// 渲染总体策略文本(按换行拆段)
function tpRenderStrategyLines(strategy) {
    if (!strategy) return '<span class="strat-empty">/</span>';
    return String(strategy).split(/\n/).filter(x => x.trim() !== '').map(x => `<span class="strat-line">${tpEscapeHtml(x)}</span>`).join('');
}

// 解析透视 xls(HTML) 为结构化数据
// 返回 { rows, colMap, errors }；errors 为解析过程中的具体格式错误（结构级/行级/卡片级）
let tpImportPivotData = null;
function tpParsePivotXls(htmlText) {
    const errors = [];
    try {
        const doc = new DOMParser().parseFromString(htmlText, 'text/html');
        const table = doc.querySelector('table');
        if (!table) { errors.push('不是有效的透视表 xls：未检测到表格结构'); return { rows: [], colMap: 0, errors }; }
        const allTrs = Array.from(table.querySelectorAll('tr'));
        if (allTrs.length < 3) { errors.push('表格行数不足，无法解析'); return { rows: [], colMap: 0, errors }; }

        const readCell = (td) => (td.innerHTML || '')
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/gi, ' ')
            .trim();

        // 1) 整表(含可能的说明横幅/多行表头/数据行)统一按视觉列展开为网格, 支持 rowspan/colspan 合并。
        //    算法: active[col] = {value, remain} 记录某视觉列被上方行 rowspan 占用, 读取时顺延合并值到本行。
        const grid = [];        // grid[r][c] = 该视觉列的单元格值(已展开 rowspan/colspan)
        const active = {};      // col -> {value, remain}
        for (const tr of allTrs) {
            const row = [];
            const tds = Array.from(tr.querySelectorAll('td,th'));
            let col = 0, ti = 0;
            while (ti < tds.length) {
                while (active[col]) { row[col] = active[col].value; col++; }
                const td = tds[ti];
                const rs = parseInt(td.getAttribute('rowspan') || '1');
                const cs = parseInt(td.getAttribute('colspan') || '1');
                const val = readCell(td);
                const startCol = col;
                row[col] = val; col++;
                for (let k = 1; k < cs; k++) row[col] = null, col++;
                if (rs > 1) active[startCol] = { value: val, remain: rs };
                ti++;
            }
            while (active[col]) { row[col] = active[col].value; col++; }
            grid.push(row);
            for (const k of Object.keys(active)) {
                active[k].remain--;
                if (active[k].remain <= 0) delete active[k];
            }
        }

        // 2) 定位表头起始行: 前两列为固定表头(版本/类型/特性/总体策略)的最顶行。
        //    (说明横幅行第0列是长句而非"版本", 不会被误判)
        const FIXED = ['版本', '类型', '特性', '总体策略'];
        let headerRow = -1;
        for (let r = 0; r < grid.length; r++) {
            const c0 = (grid[r][0] || '').trim();
            const c1 = (grid[r][1] || '').trim();
            if (FIXED.indexOf(c0) >= 0 && FIXED.indexOf(c1) >= 0) { headerRow = r; break; }
        }
        if (headerRow < 0) { errors.push('未找到“版本/类型”表头，请使用「下载模板」的模板格式'); return { rows: [], colMap: 0, errors }; }

        // 3) 表头行数 = 固定列 rowspan(第0列连续被固定表头顺延的行数, 含月/周/日期标签行)
        let headerHeight = 1;
        while (headerRow + headerHeight < grid.length &&
               FIXED.indexOf((grid[headerRow + headerHeight][0] || '').trim()) >= 0) {
            headerHeight++;
        }

        // 4) 建立 列index -> {month, week}: 月份取表头行(colspan 展开为 null, 需顺延当前月),
        //    周标签取表头第2行
        const colMap = [];
        let curMonth = NaN;
        for (let ci = 4; ci < (grid[headerRow] || []).length; ci++) {
            const monthVal = (grid[headerRow][ci] || '');
            const mNum = parseInt(monthVal.replace(/[^0-9]/g, ''));
            if (!isNaN(mNum)) curMonth = mNum;
            if (isNaN(curMonth)) continue;
            const wlabel = ((grid[headerRow + 1] && grid[headerRow + 1][ci]) || '').trim();
            let week = 0;
            const wm = wlabel.match(/第(\d+)周/);
            if (wm) week = parseInt(wm[1]);
            else if (wlabel.indexOf('月计划') >= 0) week = 0;
            colMap[ci] = { month: curMonth, week };
        }

        // 5) 数据行 = 表头之后; 按"版本|类型|特性"归并(合并单元格的多行归为一行), 卡片按 (月,周) 归位
        const rows = [];
        const rowMap = new Map();
        const start = headerRow + headerHeight;
        for (let r = start; r < grid.length; r++) {
            const row = grid[r] || [];
            const version = (row[0] || '').trim();
            const type = (row[1] || '').trim();
            const feature = (row[2] || '').trim();
            const strategy = row[3] ? row[3].trim() : null;
            const dataIdx = r - start + 1;   // 面向用户的"第 N 行"（不含表头）
            // 空行处理: 网格可能把上方 rowspan 的版本/类型/特性顺延到末行(Excel 尾部空行),
            // 若该行没有任何月/周卡片内容且无总体策略 → 视为空续行, 跳过不作为错误
            const hasAnyCell = row.slice(4).some(v => (v || '').trim() !== '');
            if (!hasAnyCell && !strategy) continue;
            if (!version || !feature) {
                const missing = [!version ? '版本' : null, !type ? '类型' : null, !feature ? '特性' : null].filter(Boolean).join('、');
                errors.push(`第 ${dataIdx} 行：缺少「${missing}」`);
                continue;
            }
            const key = version + '|' + type + '|' + feature;
            let pIdx = rowMap.get(key);
            if (pIdx === undefined) {
                pIdx = rows.length; rowMap.set(key, pIdx);
                rows.push({ version, type, feature, strategy: strategy || null, cells: {} });
            }
            for (let ci = 4; ci < row.length; ci++) {
                const cm = colMap[ci];
                if (!cm) continue;
                const cellText = row[ci] || '';
                if (!cellText) continue;
                const wkLabel = cm.week === 0 ? '月计划' : `第${cm.week}周`;
                const cardLines = cellText.split(/\n/).map(x => x.trim()).filter(Boolean);
                for (const line of cardLines) {
                    const card = tpParseCardLine(line);
                    if (!card || !card.name) {
                        errors.push(`第 ${dataIdx} 行 / ${cm.month}月${wkLabel}：卡片无法识别：「${line}」`);
                        continue;
                    }
                    const mk = String(cm.month), wk = String(cm.week);
                    if (!rows[pIdx].cells[mk]) rows[pIdx].cells[mk] = {};
                    if (!rows[pIdx].cells[mk][wk]) rows[pIdx].cells[mk][wk] = [];
                    rows[pIdx].cells[mk][wk].push(card);
                }
            }
        }
        return { rows, colMap: colMap.length, errors };
    } catch (e) {
        console.error('透视表解析失败', e);
        errors.push('透视表解析失败：' + (e && e.message ? e.message : String(e)));
        return { rows: [], colMap: 0, errors };
    }
}

// 从卡片文本行解析: 事项名 【负责人】 工时d [状态 进展] 备注:xxx
function tpParseCardLine(line) {
    let rest = line;
    let owner = '', workload = null, statusText = '', status = 'todo', remark = '';
    // 备注:xxx
    const rm = rest.match(/备注:(.+)$/);
    if (rm) { remark = rm[1].trim(); rest = rest.slice(0, rm.index).trim(); }
    // [状态 进展]
    const sm = rest.match(/\[([^\]]*)\]\s*$/);
    if (sm) {
        const sp = sm[1].trim();
        const known = ['已完成','进行中','阻塞','待办'];
        const ks = known.find(k => sp.startsWith(k));
        if (ks) { status = ({'已完成':'done','进行中':'prog','阻塞':'block','待办':'todo'})[ks]; statusText = sp.slice(ks.length).trim(); }
        else { statusText = sp; }
        rest = rest.slice(0, sm.index).trim();
    }
    // 工时 Nd
    const wm = rest.match(/(\d+(?:\.\d+)?)d\s*$/);
    if (wm) { workload = Number(wm[1]); rest = rest.slice(0, wm.index).trim(); }
    // 【负责人】
    const om = rest.match(/【([^】]*)】\s*$/);
    if (om) { owner = om[1].trim(); rest = rest.slice(0, om.index).trim(); }
    const name = rest.trim();
    return { status, status_text: statusText || null, name, owner, workload, remark: remark || null };
}

// 校验解析后的结构化透视数据(逐行逐卡片), 与后端 validateCard 规则一致
// 返回 {"0": "第1行 / 7月月计划：卡片责任人 owner 必填", ...}
function tpValidatePivotData(parsed) {
    const out = {};
    const errorsArr = (parsed && parsed.errors) || [];
    // 结构级/解析失败卡片错误(带行号上下文), 直接透传
    errorsArr.forEach(msg => { if (!out[msg]) out[msg] = 1; });
    const rows = (parsed && parsed.rows) || [];
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        const rowLabel = r.version || r.type || r.feature ? `第 ${i + 1} 行` : `第 ${i + 1} 行`;
        if (!r.version || !r.type || !r.feature) {
            const missing = [!r.version ? '版本' : null, !r.type ? '类型' : null, !r.feature ? '特性' : null].filter(Boolean).join('、');
            addValErr(out, `${rowLabel}：缺少「${missing}」`);
        }
        for (const mk of Object.keys((r && r.cells) || {})) {
            for (const wk of Object.keys(r.cells[mk] || {})) {
                const wkLabel = wk === '0' ? '月计划' : `第${wk}周`;
                for (const c of (r.cells[mk][wk] || [])) {
                    const err = tpValidateSingleCard(c);
                    if (err) addValErr(out, `${rowLabel} / ${mk}月${wkLabel}：${err}「${abbrev(c && c.name || '')}」`);
                }
            }
        }
    }
    return out;
}

// 校验单张卡片, 返回错误文案(null 表示通过), 与后端 validateCard 一致
function tpValidateSingleCard(card) {
    if (!card || typeof card !== 'object') return '卡片数据无效';
    if (card.status !== undefined && !['done', 'prog', 'block', 'todo', 'neutral'].includes(card.status)) return `卡片状态非法: ${card.status}`;
    if (card.name === undefined || card.name === null || String(card.name).trim() === '') return '卡片事项描述不能为空';
    // 责任人 / 工作量 可选（与后端 validateCard 一致）：只校验“给了就必须合法”
    if (card.workload !== undefined && card.workload !== null && card.workload !== '') {
        const w = Number(card.workload);
        if (isNaN(w) || w < 0 || w > 999.9) return '卡片工作量必须为 0~999.9 之间的数字';
    }
    if (card.remark !== undefined && card.remark !== null && String(card.remark).length > 500) return '卡片备注 remark 长度不能超过 500 字符';
    return null;
}

function addValErr(map, msg) { if (!map[msg]) map[msg] = 1; }
function abbrev(s) { s = String(s || ''); return s.length > 20 ? s.slice(0, 20) + '…' : s; }

// 下载导入模板(透视表 HTML xls, 与页面表格格式一致)
function tpDownloadImportTemplate() {
    window.open('/api/test-plan/import-template', '_blank');
}

async function tpSubmitImport() {
    const year = document.getElementById('tp-import-year').value;
    const mode = document.getElementById('tp-import-mode').value;
    const btn = document.getElementById('tp-import-submit');
    const statusEl = document.getElementById('tp-import-status');
    const previewEl = document.getElementById('tp-import-preview');

    if (!tpImportPivotData) {
        showToast('请先选择要导入的计划文件', 'warning');
        return;
    }

    btn.disabled = true; btn.textContent = '导入中…'; statusEl.textContent = '正在导入…';
    try {
        const res = await fetch('/api/test-plan/import-pivot', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ year, mode, rows: tpImportPivotData.rows })
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || '导入失败: ' + res.status);
        const sm = json.summary || {};
        previewEl.innerHTML = '<div style="padding:10px 12px;background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.3);border-radius:6px;font-size:12px;color:var(--t)">✓ 导入完成: 新建行 '+(sm.newRows||0)+' / 更新行 '+(sm.updatedRows||0)+' / 新建单元格 '+(sm.newCells||0)+' / 新建卡片 '+(sm.newCards||0)+'</div>';
        statusEl.textContent = '导入成功';
        showToast('导入完成: 新建行'+(sm.newRows||0)+' 卡片'+(sm.newCards||0), 'success');
        await tpLoadRows();
        const c = document.getElementById('test-plan-content');
        if (c) { c.innerHTML = renderTestPlanHTML(); rebindTestPlanFilters(); tpInitColResize(); applyTPFilters(); }
    } catch (e) {
        statusEl.textContent = '导入失败';
        previewEl.innerHTML = '<div style="padding:10px;background:rgba(239,68,68,0.1);border:1px solid rgba(239,68,68,0.3);border-radius:6px;color:var(--r);font-size:12px">'+tpEscapeHtml(e.message)+'</div>';
        showToast('导入失败: ' + e.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = '确认导入';
    }
}

// 导出 Excel(HTML 伪 xls, 带格式)
function tpExportXls() {
    const version = Array.from(tpFilterVersions).join(',');
    const type = Array.from(tpFilterTypes).join(',');
    const feature = document.getElementById('tp-f-feature') ? document.getElementById('tp-f-feature').value.trim() : '';
    const months = Array.from(tpCurCheckedMonths()).sort((a, b) => a - b).join(',');
    const params = new URLSearchParams();
    params.set('year', String(tpCurPlanYear()));
    if (version) params.set('version', version);
    if (type) params.set('type', type);
    if (feature) params.set('feature', feature);
    if (months) params.set('months', months);
    window.open('/api/test-plan/export-xls?' + params.toString(), '_blank');
}


async function tpSwitchYear(year) {
    const y = parseInt(year);
    const prevYear = tpCurPlanYear();
    if (tpCurrentSheet === 'personal') { tpPpPlanYear = y; }
    else { tpDfxPlanYear = y; }
    let configMonths;
    // 重新拉取该年数据
    try {
        configMonths = await tpLoadYearConfig(tpCurPlanYear());
        if (tpCurrentSheet === 'personal') {
            await tpLoadPersonalRows();
        } else {
            await tpLoadOptions();
            await tpLoadRows();
        }
    } catch (e) {
        if (tpCurrentSheet === 'personal') { tpPpPlanYear = prevYear; }
        else { tpDfxPlanYear = prevYear; }
        const sel = document.getElementById('tp-f-year');
        if (sel) sel.value = String(prevYear);
        showToast('切换年份失败: ' + e.message, 'error');
        return;
    }
    if (tpCurrentSheet === 'personal') { tpPpVisibleMonths = new Set(configMonths); }
    else { tpDfxVisibleMonths = new Set(configMonths); }
    // 更新 sheet 标题（含年份）
    tpUpdateSheetTabUI();
    // 重新渲染整个页面
    const container = document.getElementById('test-plan-content');
    if (container) {
        container.innerHTML = renderTestPlanHTML();
        // 重新绑定筛选栏事件并回填年份/月份/版本/类型筛选态
        rebindTestPlanFilters();

        if (tpCurrentSheet === 'dfx') {
            // 应用 localStorage 列宽
            document.querySelectorAll('th.month-plan-header, td.month-plan').forEach(el => {
                const m = el.dataset.month;
                const w = tpGetColWidth(m, 0, 400);
                el.style.width = w + 'px';
                el.style.maxWidth = w + 'px';
                el.style.minWidth = w + 'px';
            });
            document.querySelectorAll('th.week-header:not(.month-plan-header), tbody td[data-week]:not(.month-plan):not([data-week="0"])').forEach(el => {
                const m = el.dataset.month;
                const wIdx = el.dataset.week;
                if (!m || wIdx === undefined) return;
                const w = tpGetColWidth(m, parseInt(wIdx), 200);
                el.style.width = w + 'px';
                el.style.maxWidth = w + 'px';
                el.style.minWidth = w + 'px';
            });

            tpFocusCurrentMonth();
            applyTPFilters();
            tpInitColResize();
        } else if (tpCurrentSheet === 'personal') {
            tpFocusCurrentMonth();
            applyTPFilters();
        }
    }
}

function handleTPOutsideClick(e) {
    // 点击下拉框外部关闭所有下拉
    const anyWrapper = document.querySelector('.month-select-wrapper');
    if (anyWrapper && !anyWrapper.closest('.filter-bar')?.contains(e.target)) {
        // 点击完全不在 filter-bar 区域内的，关闭所有
        tpCloseAllDropdowns();
    } else {
        // 点击在 filter-bar 内但不在某个 wrapper 内，也关闭所有
        let inWrapper = false;
        document.querySelectorAll('.month-select-wrapper').forEach(w => {
            if (w.contains(e.target)) inWrapper = true;
        });
        if (!inWrapper) tpCloseAllDropdowns();
    }
    // 点击模态框背景关闭
    const addModal = document.getElementById('tp-add-row-modal');
    if (addModal && e.target === addModal) tpCloseAddRowModal();
    const confirmModal = document.getElementById('tp-confirm-modal');
    if (confirmModal && e.target === confirmModal) tpCloseConfirmModal();
    const cellEditorModal = document.getElementById('tp-cell-editor-modal');
    if (cellEditorModal && e.target === cellEditorModal) tpCloseCellEditor();
    const strategyEditorModal = document.getElementById('tp-strategy-editor-modal');
    if (strategyEditorModal && e.target === strategyEditorModal) tpCloseStrategyEditor();
    const ppCellModal = document.getElementById('tp-personal-cell-editor-modal');
    if (ppCellModal && e.target === ppCellModal) tpPersonalCloseCellEditor();
}

// ==================== 个人月度计划 sheet ====================

// 版本事项状态码 → 中文文案；优先使用后端给的 status_text
function formatVersionStatus(status, statusText) {
    if (statusText) return statusText;
    switch (status) {
        case 'done':  return '完成';
        case 'prog':  return '进行中';
        case 'block': return '阻塞';
        case 'todo':  return '待办';
        default:      return '';
    }
}

async function tpLoadPersonalPersonnel() {
    const res = await fetch('/api/personal-plan/personnel');
    if (!res.ok) throw new Error(`加载人员列表失败: ${res.status}`);
    const json = await res.json();
    tpPersonalPersonnel = json.data || [];
    tpPersonalContentTemplate = json.content_template || '';
    tpPersonalInitSelectedPersonnel();
}

/**
 * 初始化"个人月度计划"人员选中集合：从 localStorage 读取并校正
 * - 首次进入（null 或空）：默认全选
 * - localStorage 中已不存在的 code：移除
 * - yaml 新增的 code：默认加入
 */
function tpPersonalInitSelectedPersonnel() {
    const allCodes = tpPersonalPersonnel.map(p => p.code);
    let saved = null;
    try {
        const raw = localStorage.getItem(TP_PERSONAL_PERSONNEL_STORAGE_KEY);
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) saved = new Set(arr);
        }
    } catch (e) { saved = null; }
    if (!saved || saved.size === 0) {
        tpPersonalSelectedPersonnel = new Set(allCodes);
        tpPersonalSaveSelectedPersonnel();
        return;
    }
    const corrected = new Set();
    for (const code of allCodes) {
        if (saved.has(code)) corrected.add(code);
    }
    if (corrected.size === 0) {
        for (const code of allCodes) corrected.add(code);
    }
    tpPersonalSelectedPersonnel = corrected;
    tpPersonalSaveSelectedPersonnel();
}

function tpPersonalSaveSelectedPersonnel() {
    if (!tpPersonalSelectedPersonnel) return;
    try {
        localStorage.setItem(TP_PERSONAL_PERSONNEL_STORAGE_KEY, JSON.stringify(Array.from(tpPersonalSelectedPersonnel)));
    } catch (e) {}
}

function tpPersonalUpdatePersonnelTriggerText() {
    const total = tpPersonalPersonnel.length;
    const cnt = tpPersonalSelectedPersonnel ? tpPersonalSelectedPersonnel.size : 0;
    const valueEl = document.getElementById('tp-pp-personnelValue');
    if (!valueEl) return;
    if (cnt === total) {
        valueEl.innerHTML = `<span class="sel-summary">全部</span>`;
    } else if (cnt === 0) {
        valueEl.innerHTML = `<span class="placeholder">请选择</span>`;
    } else {
        valueEl.innerHTML = `<span class="sel-summary">已选 ${cnt}/${total}</span>`;
    }
}

function tpPersonalTogglePersonnelDropdown(event) {
    event.stopPropagation();
    tpCloseAllDropdowns();
    const wrapper = document.getElementById('tp-pp-personnelWrapper');
    if (!wrapper) return;
    const dropdown = wrapper.querySelector('.dropdown');
    const arrow = wrapper.querySelector('.arrow');
    // 打开前同步当前选中状态
    document.querySelectorAll('#tp-pp-personnelDropdown .cb').forEach(cb => cb.classList.remove('checked'));
    if (tpPersonalSelectedPersonnel) {
        for (const code of tpPersonalSelectedPersonnel) {
            const cb = document.getElementById(`tp-pp-pcb-${code}`);
            if (cb) cb.classList.add('checked');
        }
    }
    const isOpen = dropdown.classList.toggle('open');
    if (arrow) arrow.classList.toggle('open', isOpen);
}

function tpPersonalTogglePersonnelCheck(el) {
    const code = el.dataset.value;
    if (!code) return;
    const cb = document.getElementById(`tp-pp-pcb-${code}`);
    if (cb) cb.classList.toggle('checked');
}

function tpPersonalSelectAllPersonnel() {
    document.querySelectorAll('#tp-pp-personnelDropdown .cb').forEach(cb => cb.classList.add('checked'));
}

function tpPersonalSelectNonePersonnel() {
    document.querySelectorAll('#tp-pp-personnelDropdown .cb').forEach(cb => cb.classList.remove('checked'));
}

function tpPersonalConfirmPersonnel() {
    const checkedCodes = Array.from(document.querySelectorAll('#tp-pp-personnelDropdown .cb.checked'))
        .map(cb => cb.id.replace('tp-pp-pcb-', ''));
    if (checkedCodes.length === 0) {
        alert('请至少选择 1 人');
        return;
    }
    tpCloseAllDropdowns();
    tpPersonalSelectedPersonnel = new Set(checkedCodes);
    tpPersonalSaveSelectedPersonnel();
    tpPersonalUpdatePersonnelTriggerText();
    // 重渲染表格（保留 filter-bar 不动，只替换 .tp-scroll-wrap）
    const scrollWrap = document.querySelector('.tp-container .tp-scroll-wrap');
    if (scrollWrap) {
        const temp = document.createElement('div');
        temp.innerHTML = renderPersonalTable();
        const newWrap = temp.querySelector('.tp-scroll-wrap');
        if (newWrap) scrollWrap.replaceWith(newWrap);
    }
    // 同步月份过滤到新表格（隐藏月份的 <col> 需补 col-hidden）
    applyTPFiltersPersonal();
}

function tpPersonalClearPersonnelSelection() {
    document.querySelectorAll('#tp-pp-personnelDropdown .cb').forEach(cb => cb.classList.remove('checked'));
}

async function tpLoadPersonalRows() {
    const r = Math.random().toString(36).slice(2, 6);
    const res = await fetch(`/api/personal-plan/list?year=${tpCurPlanYear()}&_=${r}`);
    if (!res.ok) throw new Error(`加载个人计划失败: ${res.status}`);
    const json = await res.json();
    tpPersonalRowsCache = json.data || [];
}

function renderPersonalFilterBar() {
    const monthOptions = Array.from(tpCurVisibleMonths()).sort((a, b) => a - b).map(m =>
        `<div class="option" data-value="${m}" onclick="tpToggleCheck(this)"><span class="cb" id="tp-cb-${m}"></span><span>${m}月</span></div>`
    ).join('');
    // 人员选项：多选，每项显示 姓名 + 工号
    const personnelOptions = tpPersonalPersonnel.map(p => {
        const checked = tpPersonalSelectedPersonnel && tpPersonalSelectedPersonnel.has(p.code) ? ' checked' : '';
        return `<div class="option" data-value="${tpEscapeHtml(p.code)}" onclick="tpPersonalTogglePersonnelCheck(this)"><span class="cb${checked}" id="tp-pp-pcb-${tpEscapeHtml(p.code)}"></span><span>${tpEscapeHtml(p.name)}<span class="opt-sub">${tpEscapeHtml(p.code)}</span></span></div>`;
    }).join('');
    // trigger 显示当前人员选择
    const totalPersonnel = tpPersonalPersonnel.length;
    const selectedCount = tpPersonalSelectedPersonnel ? tpPersonalSelectedPersonnel.size : 0;
    let personnelValueHtml;
    if (selectedCount === totalPersonnel) {
        personnelValueHtml = `<span class="sel-summary">全部</span>`;
    } else if (selectedCount === 0) {
        personnelValueHtml = `<span class="placeholder">请选择</span>`;
    } else {
        personnelValueHtml = `<span class="sel-summary">已选 ${selectedCount}/${totalPersonnel}</span>`;
    }
    return `
<div class="filter-bar">
  <div class="filter-group">
    <label>年份：</label>
    <select id="tp-f-year" aria-label="计划年份" onchange="tpSwitchYear(this.value)">
      <option value="2024">2024</option>
      <option value="2025">2025</option>
      <option value="2026" selected>2026</option>
      <option value="2027">2027</option>
      <option value="2028">2028</option>
    </select>
  </div>
  <div class="filter-group">
    <label>月份：</label>
  <div class="month-select-wrapper" id="tp-monthWrapper">
    <div class="trigger" onclick="tpToggleDropdown(event)">
      <span class="value-area" id="tp-monthValue"><span class="placeholder">全部</span></span>
      <span class="arrow" id="tp-monthArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-monthDropdown">
      ${monthOptions}
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpConfirmMonths()">确定</button>
        <button class="btn-clear" onclick="tpClearMonths()">清除</button>
      </div>
    </div>
  </div>
  </div>
  <div class="filter-group">
    <label>人员：</label>
  <div class="month-select-wrapper personnel-select-wrapper" id="tp-pp-personnelWrapper">
    <div class="trigger" onclick="tpPersonalTogglePersonnelDropdown(event)">
      <span class="value-area" id="tp-pp-personnelValue">${personnelValueHtml}</span>
      <span class="arrow" id="tp-pp-personnelArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-pp-personnelDropdown">
      <div class="select-all-row">
        <span class="link" onclick="tpPersonalSelectAllPersonnel()">全选</span>
        <span class="link" onclick="tpPersonalSelectNonePersonnel()">全不选</span>
      </div>
      <div class="divider"></div>
      <div class="options-list">${personnelOptions}</div>
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpPersonalConfirmPersonnel()">确定</button>
        <button class="btn-clear" onclick="tpPersonalClearPersonnelSelection()">清除</button>
      </div>
    </div>
  </div>
  </div>
  <button class="btn outline" onclick="tpResetAll()">重置</button>
  <button class="btn outline" onclick="tpPersonalExportXls()">导出 Excel</button>
  <button class="btn outline" onclick="tpPersonalExportCsv()">导出 CSV</button>
</div>`;
}

function renderPersonalTable() {
    const months = Array.from(tpCurVisibleMonths()).sort((a, b) => a - b);
    // 人员列 width 收紧到 100，避免单月可见时过宽
    const colEls = ['<col style="width:100px;min-width:100px;max-width:120px">'];
    const checked = tpCurCheckedMonths();
    const monthSelected = checked && checked.size > 0;
    months.forEach(m => {
        const mStr = String(m);
        const hidden = monthSelected && !checked.has(mStr);
        // 隐藏月份的 <col> 直接打 col-hidden，避免依赖 applyTPFiltersPersonal 补加
        // 月份列 width 收紧到 240，单月可见时不再过宽
        colEls.push(`<col data-month="${m}"${hidden ? ' class="col-hidden"' : ''} style="width:240px;min-width:200px;max-width:240px">`);
    });

    // 表头：人员 + 各月
    let headHtml = '<thead><tr>';
    headHtml += '<th class="month-header pp-person-header" rowspan="2">人员</th>';
    months.forEach(m => {
        const mStr = String(m);
        const hidden = (!tpCurCheckedMonths() || tpCurCheckedMonths().size > 0 && !tpCurCheckedMonths().has(mStr));
        headHtml += `<th class="month-header" data-month="${m}"${hidden ? ' style="display:none"' : ''}>${m}月份计划</th>`;
    });
    headHtml += '</tr></thead>';

    // 数据行：每个人员一行（按选中人员过滤）
    const visibleRows = tpPersonalRowsCache.filter(r => !tpPersonalSelectedPersonnel || tpPersonalSelectedPersonnel.has(r.person_code));
    let bodyHtml = '<tbody id="tp-pp-tbody">';
    if (visibleRows.length === 0) {
        bodyHtml += `<tr><td colspan="${months.length + 1}" style="text-align:center;padding:24px;color:var(--t2)">暂无数据</td></tr>`;
    } else {
        for (const row of visibleRows) {
            bodyHtml += `<tr data-row-id="${row.id}" data-version-lock="${row.version_lock}">
                <td class="pp-person-cell" title="${tpEscapeHtml(row.person_name)}(${tpEscapeHtml(row.person_code)})">${tpEscapeHtml(row.person_name)}<div class="pp-person-code">${tpEscapeHtml(row.person_code)}</div></td>`;
            for (const m of months) {
                // 强确保：未选中月份直接在 HTML 中加入 style="display:none"，不依赖 CSS 类
                // 注意：tpCurCheckedMonths() 内为 string，m 为 number，统一转 string 比较
                const mStr = String(m);
                const hiddenAttr = (!tpCurCheckedMonths() || tpCurCheckedMonths().size > 0 && !tpCurCheckedMonths().has(mStr)) ? ' style="display:none"' : '';
                const cell = (row.cells && row.cells[String(m)]) || {};
                const okrContent = cell.okr_content || '';
                const versionItems = cell.version_items || [];

                const okrHtml = okrContent
                    ? tpEscapeHtml(okrContent).replace(/\n/g, '<br>')
                    : '<span class="pp-empty">输入OKR事项</span>';

                const versionHtml = versionItems.length === 0
                    ? ''
                    : versionItems.map(v => {
                        const statusLabel = formatVersionStatus(v.status, v.status_text);
                        const wl = v.workload == null ? 0 : v.workload;
                        const line = `${tpEscapeHtml(v.version)} · ${tpEscapeHtml(v.type)} · ${tpEscapeHtml(v.name)} · ${tpEscapeHtml(String(wl))}人天 · ${tpEscapeHtml(statusLabel)}`;
                        return `<span class="pp-version-item" data-status="${tpEscapeHtml(v.status)}" title="${line}">${line}</span>`;
                    }).join('');

                bodyHtml += `<td class="pp-content-cell" data-month="${m}" data-row-id="${row.id}" data-version-lock="${row.version_lock}"${hiddenAttr}>
    <div class="pp-cell-inner">
    <div class="pp-cell-okr" onclick="tpPersonalOpenCellEditor(${row.id}, ${m})" title="点击编辑 OKR">${okrHtml}</div>${versionHtml ? `\n    <div class="pp-cell-version">${versionHtml}</div>` : ''}
    </div>
</td>`;
            }
            bodyHtml += '</tr>';
        }
    }
    bodyHtml += '</tbody>';

    return `
<div class="tp-scroll-wrap">
<table id="tp-personal-table">
<colgroup>${colEls.join('')}</colgroup>
${headHtml}
${bodyHtml}
</table>
</div>`;
}


function renderPersonalCellEditorModal() {
    return `
<div id="tp-personal-cell-editor-modal" class="modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:1000;align-items:center;justify-content:center">
  <div class="modal-content" style="background:var(--surface-solid);border-radius:8px;width:720px;max-width:92vw;max-height:88vh;overflow:auto;padding:20px;box-shadow:0 8px 24px rgba(0,0,0,0.2)">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 id="tp-pp-editor-title" style="margin:0">编辑 OKR 事项</h3>
      <button onclick="tpPersonalCloseCellEditor()" style="border:none;background:transparent;font-size:20px;cursor:pointer;color:var(--t2)" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div style="margin-bottom:8px;border:1px solid var(--bd);border-radius:6px;padding:6px 10px;background:var(--surface);font-size:12px;color:var(--t2)">
      <div style="font-weight:600;color:var(--t);margin-bottom:4px">格式说明</div>
      <div style="line-height:1.6">
        <div>• OKR 事项为单行文本，多个事项之间用空格分隔，例如 <code style="background:var(--bd);padding:1px 4px;border-radius:3px">1、OKR事项：事项1：xxx 事项2：yyy</code></div>
        <div>• 版本事项由"版本DFX测试计划"按 owner 工号汇总、自动展示在单元格下半区，不可编辑</div>
      </div>
    </div>
    <input id="tp-pp-textarea" type="text" style="width:100%;font-family:Consolas,Monaco,'Courier New',monospace;font-size:13px;padding:8px 10px;box-sizing:border-box;border:1px solid var(--bd);border-radius:6px;background:var(--surface-solid);color:var(--t)" placeholder="1、OKR事项：事项1：xxx 事项2：yyy" />
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="btn outline" onclick="tpPersonalCloseCellEditor()" style="padding:0 16px;height:32px">取消</button>
      <dfx-button onclick="tpPersonalSaveCell()" data-kind="primary" data-label="保存"></dfx-button>
    </div>
  </div>
</div>`;
}

function renderPersonalStyles() {
    return `
<style>
  /* 与 DFX sheet 共用的 filter-bar / 月份下拉 / 按钮样式（避免 Personal sheet 缺样式） */
  .tp-container .filter-bar { display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:12px 16px; background:var(--surface); border:1px solid var(--bd); border-radius:8px; margin-bottom:12px; }
  .tp-container .filter-group { display:flex; align-items:center; gap:8px; }
  .tp-container .filter-group label { font-size:12px; color:var(--t2); font-weight:600; white-space:nowrap; }
  .tp-container .btn.outline.tp-pne-label { padding:0 10px; height:32px; gap:4px; user-select:none; }
  .tp-container .tp-pne-label input[type=checkbox] { width:13px; height:13px; margin:0; cursor:pointer; vertical-align:middle; accent-color:#1677ff; }
  .tp-container .filter-group select,
  .tp-container .filter-group input { padding:0 10px; border:1px solid var(--bd); border-radius:6px; font-size:12px; outline:none; background:var(--surface-solid); color:var(--t); width:90px; min-width:90px; height:32px; box-sizing:border-box; transition:border-color .15s, box-shadow .15s; }
  .tp-container .filter-group select:focus,
  .tp-container .filter-group input:focus { border-color:var(--c); box-shadow:0 0 0 3px rgba(0,212,255,0.15); }
  .tp-container .filter-group select:hover,
  .tp-container .filter-group input:hover { border-color:rgba(0,212,255,0.4); }
  .tp-container .month-select-wrapper { position:relative; display:inline-block; vertical-align:middle; width:90px; min-width:90px; }
  .tp-container .month-select-wrapper .trigger {
    display:flex; align-items:center; justify-content:space-between; gap:6px;
    padding:0 10px; border:1px solid var(--bd); border-radius:6px;
    background:var(--surface-solid); cursor:pointer; font-size:12px;
    width:100%; min-width:0; height:32px; box-sizing:border-box;
    color:var(--t); user-select:none; transition:border-color .15s;
  }
  .tp-container .month-select-wrapper .trigger:hover { border-color:#1677ff; }
  .tp-container .month-select-wrapper .trigger .arrow { font-size:10px; color:#999; margin-left:4px; transition:transform 0.2s; }
  .tp-container .month-select-wrapper .trigger .arrow.open { transform:rotate(180deg); }
  .tp-container .month-select-wrapper .placeholder { color:#999; }
  .tp-container .month-select-wrapper .value-area { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; flex:1; min-width:0; }
  .tp-container .month-select-wrapper .sel-summary { font-size:12px; color:var(--c); white-space:nowrap; }
  .tp-container .month-select-wrapper .dropdown {
    display:none; position:absolute; top:calc(100% + 4px); left:0;
    background:var(--surface-solid); border:1px solid var(--bd); border-radius:6px;
    padding:8px; min-width:180px; z-index:100; box-shadow:0 4px 12px var(--th-bg);
  }
  .tp-container .month-select-wrapper .dropdown.open { display:block; }
  .tp-container .month-select-wrapper .option {
    display:flex; align-items:center; gap:6px; padding:4px 4px; cursor:pointer; font-size:12px; border-radius:3px; color:var(--t);
  }
  .tp-container .month-select-wrapper .option:hover { background:rgba(0,212,255,0.08); }
  .tp-container .month-select-wrapper .cb {
    width:14px; height:14px; border:1.5px solid var(--bd); border-radius:3px; display:inline-flex; align-items:center; justify-content:center; font-size:10px; flex-shrink:0;
  }
  .tp-container .month-select-wrapper .cb.checked { background:#1677ff; border-color:#1677ff; }
  .tp-container .month-select-wrapper .cb.checked::after { content:"✓"; color:#fff; font-size:10px; line-height:1; }
  .tp-container .month-select-wrapper .divider { height:1px; background:var(--bd); margin:6px 0; }
  .tp-container .month-select-wrapper .actions { display:flex; gap:6px; justify-content:flex-end; }
  .tp-container .month-select-wrapper .actions button { padding:3px 12px; border:none; border-radius:4px; font-size:12px; cursor:pointer; }
  .tp-container .month-select-wrapper .btn-confirm { background:#1677ff; color:#fff; }
  .tp-container .month-select-wrapper .btn-clear { background:var(--surface); color:var(--t2); border:1px solid var(--bd); }
  .tp-container .btn.outline {
    padding:0 14px; height:32px; border:1px solid var(--bd); border-radius:6px;
    background:transparent; color:var(--t2); font-size:12px; cursor:pointer;
    display:inline-flex; align-items:center; justify-content:center; box-sizing:border-box;
    transition:border-color .15s, color .15s;
  }
  .tp-container .btn.outline:hover { border-color:#1677ff; color:#1677ff; }
  .tp-container .tp-scroll-wrap { max-height:calc(100vh - 200px); overflow:auto; border:1px solid var(--bd); border-radius:8px; }
  /* 周计划 sheet 表格不限高，避免月度计划列内容撑高时出现表格整体垂直滚动条；
     改由 .page-container 整页滚动 */
  .tp-container .tp-scroll-wrap-wp { max-height:none; overflow:visible; }
  .tp-container #tp-personal-table { table-layout:fixed; width:max-content; min-width:0; border-collapse:collapse; }
  .tp-container table { border-collapse:separate; border-spacing:0; font-size:13px; table-layout:fixed; }
  .tp-container thead th, .tp-container tbody td { box-sizing:border-box; }
  .tp-container thead th { border:1px solid var(--hover-bg-2); }
  .tp-container tbody td { border:1px solid var(--bd); }
  .tp-container thead th { background:var(--th-accent); color:var(--on-th-accent); padding:8px 6px; text-align:center; font-weight:600; font-size:13px; border:1px solid var(--hover-bg-2); z-index:2; white-space:nowrap; position:relative; }
  .tp-container thead th.month-header { background:var(--th-accent); font-weight:600; color:var(--on-th-accent); min-width:90px; }
  .tp-container tbody td { padding:4px; text-align:left; vertical-align:middle; color:var(--t); z-index:0; }
  .tp-container .col-hidden { display:none; }
  .tp-container col.col-hidden { display:none; }

  /* Personal sheet 专属样式 */
  .tp-container .pp-person-header { background:var(--th-accent); color:var(--on-th-accent); position:sticky; left:0; z-index:5; }
  .tp-container .pp-person-cell {
    background:var(--surface-solid); position:sticky; left:0; z-index:2;
    font-weight:600; padding:8px 10px; vertical-align:middle;
    border:1px solid var(--bd);
  }
  .tp-container .pp-person-code { font-size:11px; color:var(--t2); font-weight:normal; margin-top:2px; }
  /* 单元格：上=OKR 一行，下=版本事项多行（每条一行） */
  .tp-container .pp-content-cell {
    padding:0; vertical-align:top; cursor:default;
    line-height:1.6; font-size:13px; min-width:200px; max-width:240px;
  }
  /* td 不能用 display:flex（会破坏 table-cell 布局导致列堆叠），用内部 wrapper flex */
  .tp-container .pp-content-cell .pp-cell-inner {
    display:flex; flex-direction:column;
  }
  /* pp-content-cell 的 col-hidden 优先级：覆盖任何其他 display 声明 */
  .tp-container .pp-content-cell.col-hidden { display:none; }
  .tp-container #tp-personal-table thead th {
    background:var(--th-accent); color:var(--on-th-accent);
    position:sticky; top:0; z-index:5;
    border:1px solid var(--bd);
  }
  /* th/td 显式限制 max-width，避免 <col> 的 max-width 在某些渲染场景（如切换月份后
     colgroup 中第一个可见月份 col）下不被应用导致列被撑宽。
     仅匹配月份列 th（带 data-month），不影响人员列 th.pp-person-header（人员列用 col 的 max-width:120px 即可） */
  .tp-container #tp-personal-table thead th.month-header[data-month],
  .tp-container #tp-personal-table td.pp-content-cell { max-width:240px; }
  .tp-container #tp-personal-table thead th.pp-person-header {
    position:sticky; left:0; z-index:6;
  }
  .tp-container .pp-content-cell:hover { background:rgba(0,212,255,0.04); }
  .tp-container .pp-content-cell .pp-cell-okr {
    padding:6px 10px; cursor:pointer;
    white-space:normal; word-break:break-all; overflow-wrap:anywhere;
  }
  .tp-container .pp-content-cell .pp-cell-okr:hover { background:rgba(0,212,255,0.08); }
  .tp-container .pp-content-cell .pp-cell-version {
    padding:4px 10px; background:var(--surface); font-size:12px; line-height:1.5;
    display:flex; flex-direction:column; gap:2px;
  }
  .tp-container .pp-content-cell .pp-version-item {
    display:block; border-left:2px solid var(--bd); padding:0 4px 0 6px;
    white-space:normal; word-break:break-all; overflow-wrap:anywhere;
  }
  .tp-container .pp-content-cell .pp-version-item:last-child { margin-right:0; }
  .tp-container .pp-content-cell .pp-version-item[data-status="done"]  { border-left-color:#52c41a; }
  .tp-container .pp-content-cell .pp-version-item[data-status="prog"]  { border-left-color:#1677ff; }
  .tp-container .pp-content-cell .pp-version-item[data-status="block"] { border-left-color:#ff4d4f; }
  .tp-container .pp-content-cell .pp-version-item[data-status="todo"]  { border-left-color:#bfbfbf; }
  .tp-container .pp-empty { color:#bbb; font-style:italic; }
  /* 人员多选下拉（与 weekly sheet 一致） */
  .tp-container .personnel-select-wrapper { width: 110px; min-width: 110px; }
  .tp-container .personnel-select-wrapper .dropdown {
    min-width: 280px; max-height: 360px; overflow-y: auto;
  }
  .tp-container .personnel-select-wrapper .select-all-row {
    display: flex; justify-content: space-between; padding: 6px 12px; gap: 8px;
    background: var(--hover-bg); border-bottom: 1px solid var(--bd);
  }
  .tp-container .personnel-select-wrapper .select-all-row .link {
    color: #1677ff; cursor: pointer; font-size: 12px; user-select: none;
  }
  .tp-container .personnel-select-wrapper .select-all-row .link:hover { color: #0958d9; }
  .tp-container .personnel-select-wrapper .options-list {
    max-height: 240px; overflow-y: auto;
  }
  .tp-container .personnel-select-wrapper .option .opt-sub {
    color: var(--t2); font-size: 11px; margin-left: 6px;
  }
</style>`;
}

// ----- 编辑器 -----

function tpPersonalOpenCellEditor(rowId, month) {
    const row = tpPersonalRowsCache.find(r => r.id === rowId);
    if (!row) return;
    const cell = (row.cells && row.cells[String(month)]) || {};
    tpPersonalEditing = { rowId, month, versionLock: row.version_lock, okrContent: cell.okr_content || '' };

    document.getElementById('tp-pp-editor-title').textContent =
        `编辑 OKR 事项 - ${row.person_name}(${row.person_code}) · ${month}月`;
    const ta = document.getElementById('tp-pp-textarea');
    ta.value = cell.okr_content || '';
    const modal = document.getElementById('tp-personal-cell-editor-modal');
    modal.style.display = 'flex';
    setTimeout(() => ta.focus(), 50);
}

function tpPersonalCloseCellEditor() {
    const modal = document.getElementById('tp-personal-cell-editor-modal');
    if (modal) modal.style.display = 'none';
    tpPersonalEditing = null;
}

async function tpPersonalSaveCell() {
    if (!tpPersonalEditing) return;
    const { rowId, month } = tpPersonalEditing;
    const ta = document.getElementById('tp-pp-textarea');
    const okrContent = ta ? ta.value : '';

    try {
        const res = await fetch('/api/personal-plan/cell', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                row_id: rowId,
                version_lock: tpPersonalEditing.versionLock,
                cells: { [String(month)]: { okr_content: okrContent } }
            })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            alert(err.error || `保存失败: ${res.status}`);
            return;
        }
        const json = await res.json();
        // 更新本地缓存（仅 OKR 字段；version_items 由后端驱动，不在此处覆盖）
        const row = tpPersonalRowsCache.find(r => r.id === rowId);
        if (row) {
            if (!row.cells) row.cells = {};
            const existing = row.cells[String(month)] || {};
            row.cells[String(month)] = { ...existing, okr_content: okrContent, month };
            row.version_lock = json.version_lock;
        }
        // 同步 td 数据属性 + 仅刷新 OKR 区（版本区为只读、服务端汇总，不重绘）
        const td = document.querySelector(`#tp-pp-tbody td.pp-content-cell[data-row-id="${rowId}"][data-month="${month}"]`);
        if (td) {
            td.dataset.versionLock = json.version_lock;
            const okrDiv = td.querySelector('.pp-cell-okr');
            if (okrDiv) {
                okrDiv.innerHTML = okrContent
                    ? tpEscapeHtml(okrContent.replace(/\n/g, ' '))
                    : '<span class="pp-empty">输入OKR事项</span>';
            }
        }
        tpPersonalCloseCellEditor();
    } catch (e) {
        alert(`保存异常: ${e.message}`);
    }
}

// ----- 导出 -----

function tpPersonalExportXls() {
    const url = `/api/personal-plan/export-xls?year=${tpCurPlanYear()}`;
    window.open(url, '_blank');
}

function tpPersonalExportCsv() {
    const url = `/api/personal-plan/export?year=${tpCurPlanYear()}`;
    window.open(url, '_blank');
}

// ==================== 周计划 sheet ====================


function tpWpFormatMonthDay(d) {
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}${dd}`;
}

/**
 * 加载人员/严重程度/部门配置
 */
async function tpWpLoadPersonnel() {
    const res = await fetch('/api/weekly-plan/personnel');
    if (!res.ok) throw new Error(`加载人员列表失败: ${res.status}`);
    const json = await res.json();
    tpWpPersonnel = json.data || [];
    if (Array.isArray(json.severities)) tpWpSeverities = json.severities;
    if (Array.isArray(json.departments)) tpWpDepartments = json.departments;
    tpWpInitSelectedPersonnel();
}

/**
 * 初始化"人员列"选中集合：从 localStorage 读取，校正后保存
 * - 首次进入（null 或空）：默认全选
 * - localStorage 中已不存在的 code：移除
 * - yaml 新增的 code：默认加入（保持"显示"语义）
 */
function tpWpInitSelectedPersonnel() {
    const allCodes = tpWpPersonnel.map(p => p.code);
    let saved = null;
    try {
        const raw = localStorage.getItem(TP_WP_PERSONNEL_STORAGE_KEY);
        if (raw) {
            const arr = JSON.parse(raw);
            if ( Array.isArray(arr)) saved = new Set(arr);
        }
    } catch (e) { saved = null; }
    if (!saved || saved.size === 0) {
        tpWpSelectedPersonnel = new Set(allCodes);
        tpWpSaveSelectedPersonnel();
        return;
    }
    // 校正：移除已不存在的 code，新增未保存的新 code
    const corrected = new Set();
    for (const code of allCodes) {
        if (saved.has(code)) corrected.add(code);
    }
    if (corrected.size === 0) {
        // 全部已失效，回退到全选
        for (const code of allCodes) corrected.add(code);
    }
    tpWpSelectedPersonnel = corrected;
    tpWpSaveSelectedPersonnel();
}

/**
 * 保存"人员列"选中集合到 localStorage
 */
function tpWpSaveSelectedPersonnel() {
    if (!tpWpSelectedPersonnel) return;
    try {
        localStorage.setItem(TP_WP_PERSONNEL_STORAGE_KEY, JSON.stringify(Array.from(tpWpSelectedPersonnel)));
    } catch (e) { /* localStorage 不可用时忽略 */ }
}

/**
 * 加载某年某月的所有周列表
 */
async function tpWpLoadWeeks(year, month) {
    const r = Math.random().toString(36).slice(2, 6);
    const res = await fetch(`/api/weekly-plan/weeks?year=${year}&month=${month}&_=${r}`);
    if (!res.ok) throw new Error(`加载周列表失败: ${res.status}`);
    const json = await res.json();
    tpWpWeeksCache = json.data || [];
    if (Array.isArray(json.day_names)) {
        // 后端返回 [{key,name}]，前端期望 day_names 是对象；当前后端返回对象
    }
    if (json.day_names && typeof json.day_names === 'object') {
        tpWpDayNames = json.day_names;
    }
    // 默认选中当前周
    if (tpWpWeeksCache.length > 0) {
        const currentWeekStart = json.current_week_start;
        const matched = tpWpWeeksCache.find(w => w.weekStart === currentWeekStart);
        tpWpWeekStart = matched ? matched.weekStart : tpWpWeeksCache[0].weekStart;
    } else {
        tpWpWeekStart = '';
    }
}

/**
 * 加载当前选中周的所有人员数据
 */
async function tpWpLoadRows() {
    if (!tpWpWeekStart) {
        tpWpRowsCache = [];
        return;
    }
    const r = Math.random().toString(36).slice(2, 6);
    const res = await fetch(`/api/weekly-plan/list?weekStart=${tpWpWeekStart}&_=${r}`);
    if (!res.ok) throw new Error(`加载周计划失败: ${res.status}`);
    const json = await res.json();
    tpWpRowsCache = json.data || [];
}

/**
 * 切换年份
 */
async function tpWpSwitchYear(year) {
    const y = parseInt(year);
    if (isNaN(y)) return;
    const prev = tpWpPlanYear;
    tpWpPlanYear = y;
    try {
        await tpWpLoadWeeks(y, tpWpPlanMonth);
        await tpWpLoadRows();
    } catch (e) {
        tpWpPlanYear = prev;
        showToast('切换年份失败: ' + e.message, 'error');
        const c = document.getElementById('test-plan-content');
        if (c) c.innerHTML = renderTestPlanHTML();
        return;
    }
    tpUpdateSheetTabUI();
    const container = document.getElementById('test-plan-content');
    if (container) container.innerHTML = renderTestPlanHTML();
}

/**
 * 切换月份
 */
async function tpWpSwitchMonth(month) {
    const m = parseInt(month);
    if (isNaN(m) || m < 1 || m > 12) return;
    const prev = tpWpPlanMonth;
    tpWpPlanMonth = m;
    try {
        await tpWpLoadWeeks(tpWpPlanYear, m);
        await tpWpLoadRows();
    } catch (e) {
        tpWpPlanMonth = prev;
        showToast('切换月份失败: ' + e.message, 'error');
        const c = document.getElementById('test-plan-content');
        if (c) c.innerHTML = renderTestPlanHTML();
        return;
    }
    tpUpdateSheetTabUI();
    const container = document.getElementById('test-plan-content');
    if (container) container.innerHTML = renderTestPlanHTML();
}

/**
 * 切换周
 */
async function tpWpSwitchWeek(weekStart) {
    if (!weekStart) return;
    const prev = tpWpWeekStart;
    tpWpWeekStart = weekStart;
    try {
        await tpWpLoadRows();
    } catch (e) {
        tpWpWeekStart = prev;
        showToast('切换周失败: ' + e.message, 'error');
        const c = document.getElementById('test-plan-content');
        if (c) c.innerHTML = renderTestPlanHTML();
        return;
    }
    tpUpdateSheetTabUI();
    const container = document.getElementById('test-plan-content');
    if (container) container.innerHTML = renderTestPlanHTML();
}

/**
 * 渲染顶部筛选栏（结构/样式严格对齐个人月度计划）
 * - 年份：原生 <select>（与个人月度计划一致）
 * - 月份：自定义下拉 month-select-wrapper（与个人月度计划同款结构，单选语义）
 * - 周：自定义下拉 week-select-wrapper，结构/样式与月份一致，单选语义
 */
function renderWeeklyFilterBar() {
    const yearOptions = [2024, 2025, 2026, 2027, 2028].map(y =>
        `<option value="${y}"${y === tpWpPlanYear ? ' selected' : ''}>${y}</option>`
    ).join('');
    // 月份选项 1~12，结构与个人月度计划一致：.option + .cb + 文本
    const monthOptions = Array.from({ length: 12 }, (_, i) => i + 1).map(m =>
        `<div class="option" data-value="${m}" onclick="tpWpToggleMonthCheck(this)"><span class="cb" id="tp-wp-cb-${m}"></span><span>${m}月</span></div>`
    ).join('');
    // 周选项：当前年月所有周
    const weekOptions = tpWpWeeksCache.map(w =>
        `<div class="option" data-value="${w.weekStart}" onclick="tpWpToggleWeekCheck(this)"><span class="cb" id="tp-wp-wcb-${w.weekStart}"></span><span>${w.label}</span></div>`
    ).join('');
    // 人员选项：多选，每项显示 姓名 + 工号
    const personnelOptions = tpWpPersonnel.map(p => {
        const checked = tpWpSelectedPersonnel && tpWpSelectedPersonnel.has(p.code) ? ' checked' : '';
        return `<div class="option" data-value="${tpEscapeHtml(p.code)}" onclick="tpWpTogglePersonnelCheck(this)"><span class="cb${checked}" id="tp-wp-pcb-${tpEscapeHtml(p.code)}"></span><span>${tpEscapeHtml(p.name)}<span class="opt-sub">${tpEscapeHtml(p.code)}</span></span></div>`;
    }).join('');
    // trigger 显示当前月份
    const monthValueHtml = `<span class="sel-summary">${tpWpPlanMonth}月</span>`;
    // trigger 显示当前周
    const weekMatched = tpWpWeeksCache.find(w => w.weekStart === tpWpWeekStart);
    const weekValueHtml = weekMatched
        ? `<span class="sel-summary">${weekMatched.label}</span>`
        : `<span class="placeholder">请选择</span>`;
    // trigger 显示当前人员选择
    const totalPersonnel = tpWpPersonnel.length;
    const selectedCount = tpWpSelectedPersonnel ? tpWpSelectedPersonnel.size : 0;
    let personnelValueHtml;
    if (selectedCount === totalPersonnel) {
        personnelValueHtml = `<span class="sel-summary">全部</span>`;
    } else if (selectedCount === 0) {
        personnelValueHtml = `<span class="placeholder">请选择</span>`;
    } else {
        personnelValueHtml = `<span class="sel-summary">已选 ${selectedCount}/${totalPersonnel}</span>`;
    }
    return `
<div class="filter-bar">
  <div class="filter-group">
    <label>年份：</label>
    <select id="tp-wp-year" onchange="tpWpSwitchYear(this.value)">${yearOptions}</select>
  </div>
  <div class="filter-group">
    <label>月份：</label>
  <div class="month-select-wrapper" id="tp-wp-monthWrapper">
    <div class="trigger" onclick="tpWpToggleMonthDropdown(event)">
      <span class="value-area" id="tp-wp-monthValue">${monthValueHtml}</span>
      <span class="arrow" id="tp-wp-monthArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-wp-monthDropdown">
      ${monthOptions}
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpWpConfirmMonth()">确定</button>
        <button class="btn-clear" onclick="tpWpClearMonthSelection()">清除</button>
      </div>
    </div>
  </div>
  </div>
  <div class="filter-group">
    <label>周：</label>
  <div class="month-select-wrapper" id="tp-wp-weekWrapper">
    <div class="trigger" onclick="tpWpToggleWeekDropdown(event)">
      <span class="value-area" id="tp-wp-weekValue">${weekValueHtml}</span>
      <span class="arrow" id="tp-wp-weekArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-wp-weekDropdown">
      ${weekOptions}
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpWpConfirmWeek()">确定</button>
        <button class="btn-clear" onclick="tpWpClearWeekSelection()">清除</button>
      </div>
    </div>
  </div>
  </div>
  <div class="filter-group">
    <label>人员：</label>
  <div class="month-select-wrapper personnel-select-wrapper" id="tp-wp-personnelWrapper">
    <div class="trigger" onclick="tpWpTogglePersonnelDropdown(event)">
      <span class="value-area" id="tp-wp-personnelValue">${personnelValueHtml}</span>
      <span class="arrow" id="tp-wp-personnelArrow">▼</span>
    </div>
    <div class="dropdown" id="tp-wp-personnelDropdown">
      <div class="select-all-row">
        <span class="link" onclick="tpWpSelectAllPersonnel()">全选</span>
        <span class="link" onclick="tpWpSelectNonePersonnel()">全不选</span>
      </div>
      <div class="divider"></div>
      <div class="options-list">${personnelOptions}</div>
      <div class="divider"></div>
      <div class="actions">
        <button class="btn-confirm" onclick="tpWpConfirmPersonnel()">确定</button>
        <button class="btn-clear" onclick="tpWpClearPersonnelSelection()">清除</button>
      </div>
    </div>
  </div>
  </div>
</div>`;
}

/**
 * 切换月份下拉框（开/关），与个人月度计划 tpToggleDropdown 行为一致
 */
function tpWpToggleMonthDropdown(event) {
    event.stopPropagation();
    tpCloseAllDropdowns();
    const wrapper = document.getElementById('tp-wp-monthWrapper');
    if (!wrapper) return;
    const dropdown = wrapper.querySelector('.dropdown');
    const arrow = wrapper.querySelector('.arrow');
    // 打开前同步当前选中月份的勾选状态
    document.querySelectorAll('#tp-wp-monthDropdown .cb').forEach(cb => cb.classList.remove('checked'));
    const curCb = document.getElementById(`tp-wp-cb-${tpWpPlanMonth}`);
    if (curCb) curCb.classList.add('checked');
    const isOpen = dropdown.classList.toggle('open');
    if (arrow) arrow.classList.toggle('open', isOpen);
}

/**
 * 勾选某个月份（单选语义：勾选新月份时自动取消其它勾选）
 * 与个人月度计划 tpToggleCheck 行为相似，但不立即触发查询，等待"确定"按钮
 * @param {HTMLElement} el .option 元素
 */
function tpWpToggleMonthCheck(el) {
    const m = parseInt(el.dataset.value);
    if (isNaN(m)) return;
    // 单选：清除所有勾选，只保留当前
    document.querySelectorAll('#tp-wp-monthDropdown .cb').forEach(cb => cb.classList.remove('checked'));
    const cb = document.getElementById(`tp-wp-cb-${m}`);
    if (cb) cb.classList.add('checked');
}

/**
 * 点击"确定"按钮：应用当前 .cb.checked 的月份并切换
 */
function tpWpConfirmMonth() {
    const checkedCb = document.querySelector('#tp-wp-monthDropdown .cb.checked');
    if (!checkedCb) {
        // 没勾选任何项，关闭下拉
        tpCloseAllDropdowns();
        return;
    }
    const m = parseInt(checkedCb.id.replace('tp-wp-cb-', ''));
    // 关闭下拉
    tpCloseAllDropdowns();
    // 更新 trigger 显示
    const valueEl = document.getElementById('tp-wp-monthValue');
    if (valueEl) valueEl.innerHTML = `<span class="sel-summary">${m}月</span>`;
    // 触发月份切换
    tpWpSwitchMonth(m);
}

/**
 * 点击"清除"按钮：清除下拉中的勾选状态（不动当前选中的 tpWpPlanMonth）
 * 与个人月度计划 tpClearMonths 行为相似——但个人月度计划"清除"会重新显示所有月份，
 * 周计划"清除"只是清除勾选高亮（用户可重新勾选），不立即触发查询
 */
function tpWpClearMonthSelection() {
    document.querySelectorAll('#tp-wp-monthDropdown .cb').forEach(cb => cb.classList.remove('checked'));
}

// ===== 周下拉（结构与月份下拉完全一致，单选语义） =====

/**
 * 切换周下拉框（开/关）
 */
function tpWpToggleWeekDropdown(event) {
    event.stopPropagation();
    tpCloseAllDropdowns();
    const wrapper = document.getElementById('tp-wp-weekWrapper');
    if (!wrapper) return;
    const dropdown = wrapper.querySelector('.dropdown');
    const arrow = wrapper.querySelector('.arrow');
    // 打开前同步当前选中周的勾选状态
    document.querySelectorAll('#tp-wp-weekDropdown .cb').forEach(cb => cb.classList.remove('checked'));
    const curCb = document.getElementById(`tp-wp-wcb-${tpWpWeekStart}`);
    if (curCb) curCb.classList.add('checked');
    const isOpen = dropdown.classList.toggle('open');
    if (arrow) arrow.classList.toggle('open', isOpen);
}

/**
 * 勾选某个周（单选语义：勾选新周时自动取消其它勾选，不立即触发查询）
 */
function tpWpToggleWeekCheck(el) {
    const w = el.dataset.value;
    if (!w) return;
    document.querySelectorAll('#tp-wp-weekDropdown .cb').forEach(cb => cb.classList.remove('checked'));
    const cb = document.getElementById(`tp-wp-wcb-${w}`);
    if (cb) cb.classList.add('checked');
}

/**
 * 点击"确定"按钮：应用当前勾选的周并切换
 */
function tpWpConfirmWeek() {
    const checkedCb = document.querySelector('#tp-wp-weekDropdown .cb.checked');
    if (!checkedCb) {
        tpCloseAllDropdowns();
        return;
    }
    const w = checkedCb.id.replace('tp-wp-wcb-', '');
    tpCloseAllDropdowns();
    const valueEl = document.getElementById('tp-wp-weekValue');
    if (valueEl) {
        const matched = tpWpWeeksCache.find(x => x.weekStart === w);
        if (matched) valueEl.innerHTML = `<span class="sel-summary">${matched.label}</span>`;
    }
    tpWpSwitchWeek(w);
}

/**
 * 点击"清除"按钮：清除下拉中的勾选状态
 */
function tpWpClearWeekSelection() {
    document.querySelectorAll('#tp-wp-weekDropdown .cb').forEach(cb => cb.classList.remove('checked'));
}

// ===== 人员下拉（多选语义，与月份/周下拉结构一致，但允许多选） =====

/**
 * 切换人员下拉框（开/关）
 * 打开时同步当前 tpWpSelectedPersonnel 集合的勾选状态
 */
function tpWpTogglePersonnelDropdown(event) {
    event.stopPropagation();
    tpCloseAllDropdowns();
    const wrapper = document.getElementById('tp-wp-personnelWrapper');
    if (!wrapper) return;
    const dropdown = wrapper.querySelector('.dropdown');
    const arrow = wrapper.querySelector('.arrow');
    // 打开前同步当前选中状态
    document.querySelectorAll('#tp-wp-personnelDropdown .cb').forEach(cb => cb.classList.remove('checked'));
    if (tpWpSelectedPersonnel) {
        for (const code of tpWpSelectedPersonnel) {
            const cb = document.getElementById(`tp-wp-pcb-${code}`);
            if (cb) cb.classList.add('checked');
        }
    }
    const isOpen = dropdown.classList.toggle('open');
    if (arrow) arrow.classList.toggle('open', isOpen);
}

/**
 * 勾选/取消勾选某个人（多选语义，不立即触发，等"确定"按钮）
 */
function tpWpTogglePersonnelCheck(el) {
    const code = el.dataset.value;
    if (!code) return;
    const cb = document.getElementById(`tp-wp-pcb-${code}`);
    if (cb) cb.classList.toggle('checked');
}

/**
 * 全选（仅在 dropdown 内高亮全部 .cb，不立即应用）
 */
function tpWpSelectAllPersonnel() {
    document.querySelectorAll('#tp-wp-personnelDropdown .cb').forEach(cb => cb.classList.add('checked'));
}

/**
 * 全不选（仅在 dropdown 内取消全部 .cb，不立即应用）
 */
function tpWpSelectNonePersonnel() {
    document.querySelectorAll('#tp-wp-personnelDropdown .cb').forEach(cb => cb.classList.remove('checked'));
}

/**
 * 点击"确定"按钮：应用当前 dropdown 中 .cb.checked 的人员集合
 * 空选择时弹提示，不应用
 */
function tpWpConfirmPersonnel() {
    const checkedCodes = Array.from(document.querySelectorAll('#tp-wp-personnelDropdown .cb.checked'))
        .map(cb => cb.id.replace('tp-wp-pcb-', ''));
    if (checkedCodes.length === 0) {
        alert('请至少选择 1 人');
        return;
    }
    tpCloseAllDropdowns();
    tpWpSelectedPersonnel = new Set(checkedCodes);
    tpWpSaveSelectedPersonnel();
    // 更新 trigger 显示
    tpWpUpdatePersonnelTriggerText();
    // 仅重渲染两个 .tp-wp-section（表格1 / 表格2），保留 filter-bar 不动
    const sections = document.querySelectorAll('.tp-container .tp-wp-section');
    if (sections.length === 2) {
        const html = renderWeeklyTables();
        // renderWeeklyTables 返回两个 .tp-wp-section，用 temp div 解析后分别替换
        const temp = document.createElement('div');
        temp.innerHTML = html;
        const newSections = temp.querySelectorAll('.tp-wp-section');
        if (newSections.length === 2) {
            sections[0].replaceWith(newSections[0]);
            sections[1].replaceWith(newSections[1]);
        }
    }
}

/**
 * 点击"清除"按钮：清除 dropdown 中所有勾选（不立即触发，需点确定）
 */
function tpWpClearPersonnelSelection() {
    document.querySelectorAll('#tp-wp-personnelDropdown .cb').forEach(cb => cb.classList.remove('checked'));
}

/**
 * 更新人员下拉 trigger 显示文案
 */
function tpWpUpdatePersonnelTriggerText() {
    const total = tpWpPersonnel.length;
    const cnt = tpWpSelectedPersonnel ? tpWpSelectedPersonnel.size : 0;
    const valueEl = document.getElementById('tp-wp-personnelValue');
    if (!valueEl) return;
    if (cnt === total) {
        valueEl.innerHTML = `<span class="sel-summary">全部</span>`;
    } else if (cnt === 0) {
        valueEl.innerHTML = `<span class="placeholder">请选择</span>`;
    } else {
        valueEl.innerHTML = `<span class="sel-summary">已选 ${cnt}/${total}</span>`;
    }
}

/**
 * 渲染两个表格
 */
function renderWeeklyTables() {
    if (!tpWpWeekStart) {
        return `<div class="tp-loading" style="padding:40px;text-align:center;color:var(--t2)">该月份暂无周数据</div>`;
    }
    return `
<div class="tp-wp-section">
  <h3 class="tp-wp-section-title">缺陷单</h3>
  ${renderWeeklyTable1()}
</div>
<div class="tp-wp-section">
  <h3 class="tp-wp-section-title">本周计划/进展</h3>
  ${renderWeeklyTable2()}
</div>`;
}

/**
 * 表格1：缺陷单（人员 × 7天，单元格内多条缺陷单）
 */
function renderWeeklyTable1() {
    const weekStartD = new Date(tpWpWeekStart);
    const dayCols = [];
    for (let day = 1; day <= 7; day++) {
        const dd = new Date(weekStartD);
        dd.setDate(dd.getDate() + day - 1);
        dayCols.push({ day, label: `${tpWpFormatMonthDay(dd)} ${tpWpDayNames[day]}` });
    }

    let headHtml = '<thead><tr><th class="wp-person-header">人员</th>';
    for (const c of dayCols) {
        headHtml += `<th>${tpEscapeHtml(c.label)}</th>`;
    }
    headHtml += '</tr></thead>';

    let bodyHtml = '<tbody id="tp-wp-tbody-1">';
    const visibleRows = tpWpRowsCache.filter(r => !tpWpSelectedPersonnel || tpWpSelectedPersonnel.has(r.person_code));
    if (visibleRows.length === 0) {
        bodyHtml += `<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--t2)">暂无数据</td></tr>`;
    } else {
        for (const row of visibleRows) {
            bodyHtml += `<tr data-row-id="${row.id}">
                <td class="wp-person-cell" title="${tpEscapeHtml(row.person_name)}(${tpEscapeHtml(row.person_code)})">${tpEscapeHtml(row.person_name)}<div class="wp-person-code">${tpEscapeHtml(row.person_code)}</div></td>`;
            for (const c of dayCols) {
                const issues = (row.issues && row.issues[String(c.day)]) || [];
                let cellHtml;
                if (issues.length === 0) {
                    cellHtml = '<span class="wp-empty">点击录入缺陷单</span>';
                } else {
                    cellHtml = issues.map(it =>
                        tpWpIssueItemHtml(it)
                    ).join('<br>');
                }
                bodyHtml += `<td class="wp-issue-cell" data-row-id="${row.id}" data-day="${c.day}" onclick="tpWpOpenIssueEditor(${row.id}, ${c.day})">${cellHtml}</td>`;
            }
            bodyHtml += '</tr>';
        }
    }
    bodyHtml += '</tbody>';

    return `
<div class="tp-scroll-wrap tp-scroll-wrap-wp">
<table id="tp-wp-table-1">
${headHtml}
${bodyHtml}
</table>
</div>`;
}

/**
 * 表格2：今日计划（人员 × 月度计划 + 周计划 + 7天）
 */
function renderWeeklyTable2() {
    const weekStartD = new Date(tpWpWeekStart);
    const dayCols = [];
    for (let day = 1; day <= 7; day++) {
        const dd = new Date(weekStartD);
        dd.setDate(dd.getDate() + day - 1);
        dayCols.push({ day, label: `${tpWpFormatMonthDay(dd)} ${tpWpDayNames[day]}` });
    }

    let headHtml = '<thead><tr><th class="wp-person-header">人员</th><th>月度计划</th><th>周计划</th>';
    for (const c of dayCols) {
        headHtml += `<th>${tpEscapeHtml(c.label)}</th>`;
    }
    headHtml += '</tr></thead>';

    let bodyHtml = '<tbody id="tp-wp-tbody-2">';
    const visibleRows2 = tpWpRowsCache.filter(r => !tpWpSelectedPersonnel || tpWpSelectedPersonnel.has(r.person_code));
    if (visibleRows2.length === 0) {
        bodyHtml += `<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--t2)">暂无数据</td></tr>`;
    } else {
        for (const row of visibleRows2) {            bodyHtml += `<tr data-row-id="${row.id}">
                <td class="wp-person-cell" title="${tpEscapeHtml(row.person_name)}(${tpEscapeHtml(row.person_code)})">${tpEscapeHtml(row.person_name)}<div class="wp-person-code">${tpEscapeHtml(row.person_code)}</div></td>
                <td class="wp-month-plan-cell">
                    <div class="wp-month-plan-inner">
                        <div class="wp-month-plan-okr">${row.month_plan_content ? tpEscapeHtml(row.month_plan_content).replace(/\n/g, '<br>') : '<span class="wp-empty">无月度OKR</span>'}</div>
                        ${Array.isArray(row.month_plan_cards) && row.month_plan_cards.length
                            ? `<div class="wp-month-plan-version">${row.month_plan_cards.map(v => {
                                const statusLabel = formatVersionStatus(v.status, v.status_text);
                                const wl = v.workload == null ? 0 : v.workload;
                                const line = `${tpEscapeHtml(v.version)} · ${tpEscapeHtml(v.type)} · ${tpEscapeHtml(v.name)} · ${tpEscapeHtml(String(wl))}人天 · ${tpEscapeHtml(statusLabel)}`;
                                return `<span class="pp-version-item" data-status="${tpEscapeHtml(v.status)}" title="${line}">${line}</span>`;
                            }).join('')}</div>`
                            : ''}
                    </div>
                </td>
                <td class="wp-week-plan-cell" data-row-id="${row.id}" data-version-lock="${row.version_lock}">
                    <div class="wp-week-plan-inner">
                        <div class="wp-week-plan-dfx">${Array.isArray(row.dfx_week_plan_content) && row.dfx_week_plan_content.length ? row.dfx_week_plan_content.map(c => renderDfxWeekCard(c)).join('') : '<span class="wp-empty">无DFX周计划</span>'}</div>
                        <div class="wp-week-plan-input" onclick="tpWpOpenWeekPlanEditor(${row.id}, ${row.version_lock})">${renderWeekPlanContentCards(row.week_plan_content)}</div>
                    </div>
                </td>`;
            for (const c of dayCols) {
                const cell = (row.cells && row.cells[String(c.day)]) || {};
                const dayPlan = cell.day_plan || '';
                const cards = Array.isArray(cell.cards) ? cell.cards : [];
                const content = cards.length > 0
                    ? cards.map(card => renderCard(card, { hideOwnerAndWorkload: true })).join('')
                    : (dayPlan ? tpEscapeHtml(dayPlan.replace(/\n/g, ' ')) : '<span class="wp-empty">点击输入</span>');
                bodyHtml += `<td class="wp-day-plan-cell" data-row-id="${row.id}" data-day="${c.day}" data-version-lock="${row.version_lock}" onclick="tpWpOpenCellEditor(${row.id}, ${c.day}, ${row.version_lock})">${content}</td>`;
            }
            bodyHtml += '</tr>';
        }
    }
    bodyHtml += '</tbody>';

    // 若所有可见行都没有内容，表格宽度按默认 100%；有内容时按内容自适应（最大宽度 200%）
    const hasAnyContent = visibleRows2.some(r =>
        (r.week_plan_content && r.week_plan_content.trim()) ||
        (Array.isArray(r.dfx_week_plan_content) && r.dfx_week_plan_content.length) ||
        Object.values(r.cells || {}).some(c => c && (
            (c.day_plan && c.day_plan.trim()) ||
            (Array.isArray(c.cards) && c.cards.length)
        ))
    );
    const tableClass = hasAnyContent ? 'wp-table-content' : '';

    return `
<div class="tp-scroll-wrap tp-scroll-wrap-wp">
<table id="tp-wp-table-2"${tableClass ? ` class="${tableClass}"` : ''}>
${headHtml}
${bodyHtml}
</table>
</div>`;
}

/**
 * 表格2 周计划编辑模态框
 */
function renderWeeklyWeekPlanEditorModal() {
    return `
<div id="tp-wp-week-plan-editor-modal" class="modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:1000;align-items:center;justify-content:center">
  <div class="modal-content" style="background:var(--surface-solid);border-radius:8px;width:720px;max-width:92vw;max-height:88vh;overflow:auto;display:flex;flex-direction:column;padding:20px;box-shadow:0 8px 24px rgba(0,0,0,0.2)">
    <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0">编辑周计划</h3>
      <button onclick="tpWpCloseWeekPlanEditor()" style="border:none;background:transparent;font-size:20px;cursor:pointer;color:var(--t2)" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
<div class="modal-body" style="flex:1">
      <div style="margin-bottom:8px;padding:8px 12px;background:var(--surface);border-radius:4px;font-size:11px;color:var(--t2);line-height:1.6">
        <div style="font-weight:600;color:var(--t);margin-bottom:4px">格式说明</div>
        <div>• 每个事项以 <code>事项N：</code> 开头，N 为 1~99 数字</div>
        <div>• 3 个字段（必须按顺序）：1）事项描述 / 2）工作量：X人天 / 3）进展</div>
        <div>• 进展取值：<code>~~已完成~~</code> = 完成 / <code>~~阻塞~~</code> = 阻塞 / 百分比如 <code>60%</code> = 进行中 / 空 = 待办</div>
      </div>
      <textarea id="tp-wp-week-plan-textarea" rows="20" style="width:100%;font-family:Consolas,Monaco,'Courier New',monospace;font-size:13px;line-height:1.5;padding:8px;resize:vertical;min-height:300px;box-sizing:border-box;border:1px solid var(--bd);border-radius:6px;background:var(--surface-solid);color:var(--t)" placeholder="事项1：
  1）khoas框架搭建；
  2）工作量：1人天；
  3）进展：~~已完成~~
事项2：
  1）负载模型建设；
  2）工作量：2人天；
  3）进展：60%"></textarea>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="btn outline" onclick="tpFormatWpWeekTextarea()" style="padding:0 16px;height:32px">整理为标准格式</button>
      <button class="btn outline" onclick="tpWpCloseWeekPlanEditor()" style="padding:0 16px;height:32px">取消</button>
      <dfx-button onclick="tpWpSaveWeekPlan()" data-kind="primary" data-label="保存"></dfx-button>
    </div>
  </div>
</div>`;
}

/**
 * DFX 周计划卡片"编辑进度"小模态（仅 status + status_text）
 */
function renderWpDfxCardProgressEditorModal() {
    return `
<div id="tp-wp-dfx-progress-modal" class="modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:1001;align-items:center;justify-content:center">
  <div class="modal-content" style="background:var(--surface-solid);border-radius:8px;width:380px;max-width:92vw;padding:20px;box-shadow:0 8px 24px rgba(0,0,0,0.2)">
    <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 style="margin:0">编辑进度</h3>
      <button onclick="tpWpCloseDfxCardProgressEditor()" style="border:none;background:transparent;font-size:20px;cursor:pointer;color:var(--t2)" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div class="modal-body">
      <div style="margin-bottom:12px">
        <label style="display:block;font-size:12px;color:var(--t2);margin-bottom:4px">状态</label>
        <select id="tp-wp-dfx-status" style="width:100%;padding:6px 8px;box-sizing:border-box;border:1px solid var(--bd);border-radius:4px;background:var(--surface-solid);color:var(--t)" onchange="tpWpToggleDfxStatusText()">
          <option value="done">已完成</option>
          <option value="prog">进行中</option>
          <option value="block">阻塞</option>
          <option value="todo">待办</option>
          <option value="neutral">无</option>
        </select>
      </div>
      <div style="margin-bottom:12px">
        <label style="display:block;font-size:12px;color:var(--t2);margin-bottom:4px">进展（仅"进行中"需要填写百分比）</label>
        <input id="tp-wp-dfx-status-text" type="text" placeholder="如 60%" style="width:100%;padding:6px 8px;box-sizing:border-box;border:1px solid var(--bd);border-radius:4px;background:var(--surface-solid);color:var(--t)">
      </div>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="btn outline" onclick="tpWpCloseDfxCardProgressEditor()" style="padding:0 16px;height:32px">取消</button>
      <dfx-button onclick="tpWpSaveDfxCardProgress()" data-kind="primary" data-label="保存"></dfx-button>
    </div>
  </div>
</div>`;
}

/**
 * 表格2 日计划编辑模态框
 */
function renderWeeklyCellEditorModal() {
    return `
<div id="tp-wp-cell-editor-modal" class="modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:1000;align-items:center;justify-content:center">
  <div class="modal-content" style="background:var(--surface-solid);border-radius:8px;width:720px;max-width:92vw;max-height:88vh;overflow:auto;display:flex;flex-direction:column;padding:20px;box-shadow:0 8px 24px rgba(0,0,0,0.2)">
    <div class="modal-header" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 id="tp-wp-cell-editor-title" style="margin:0">编辑当日计划/进展</h3>
      <button onclick="tpWpCloseCellEditor()" style="border:none;background:transparent;font-size:20px;cursor:pointer;color:var(--t2)" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
<div class="modal-body" style="flex:1">
      <div style="margin-bottom:8px;padding:8px 12px;background:var(--surface);border-radius:4px;font-size:11px;color:var(--t2);line-height:1.6">
        <div style="font-weight:600;color:var(--t);margin-bottom:4px">格式说明</div>
        <div>• 文本分两段：以 <code>[计划]</code> 和 <code>[进展]</code> 各开一段</div>
        <div>• [计划] 段：1 个字段 1）事项描述</div>
        <div>• [进展] 段：1）进展（<code>~~已完成~~</code>/<code>~~阻塞~~</code>/百分比/空） 2）备注：可选，缺少则省略 2）行</div>
        <div>• 两段事项按"事项N"序号对齐合并，序号必须一一对应</div>
      </div>
      <textarea id="tp-wp-cell-textarea" rows="20" style="width:100%;font-family:Consolas,Monaco,'Courier New',monospace;font-size:13px;line-height:1.5;padding:8px;resize:vertical;min-height:300px;box-sizing:border-box;border:1px solid var(--bd);border-radius:6px;background:var(--surface-solid);color:var(--t)" placeholder="[计划]
事项1：
  1）完成HCI7.0.0 SRM容灾测试方案设计；

[进展]
事项1:
  1）进展：60%；
  2）备注：由于事项调整，未全部完成"></textarea>
    </div>
    <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px">
      <button class="btn outline" onclick="tpFormatWpCellTextarea()" style="padding:0 16px;height:32px">整理为标准格式</button>
      <button class="btn outline" onclick="tpWpCloseCellEditor()" style="padding:0 16px;height:32px">取消</button>
      <dfx-button onclick="tpWpSaveCell()" data-kind="primary" data-label="保存"></dfx-button>
    </div>
  </div>
</div>`;
}

/**
 * 表格1 缺陷单编辑模态框
 */
function renderWeeklyIssueEditorModal() {
    return `
<div id="tp-wp-issue-editor-modal" class="modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.5);z-index:1000;align-items:center;justify-content:center">
  <div class="modal-content" style="background:var(--surface-solid);border-radius:8px;width:680px;max-width:92vw;max-height:88vh;overflow:auto;padding:20px;box-shadow:0 8px 24px rgba(0,0,0,0.2)">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
      <h3 id="tp-wp-issue-editor-title" style="margin:0">缺陷单管理</h3>
      <button onclick="tpWpCloseIssueEditor()" style="border:none;background:transparent;font-size:20px;cursor:pointer;color:var(--t2)" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
    </div>
    <div id="tp-wp-issue-list" style="margin-bottom:12px"></div>
    <div style="border-top:1px solid var(--bd);padding-top:12px">
      <div style="font-weight:600;margin-bottom:8px">新增缺陷单</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <input id="tp-wp-issue-no" type="text" placeholder="缺陷单号" style="flex:1;min-width:160px;padding:6px 10px;border:1px solid var(--bd);border-radius:6px;background:var(--surface-solid);color:var(--t)" />
        <input id="tp-wp-issue-version" type="text" placeholder="版本号" style="width:140px;padding:6px 10px;border:1px solid var(--bd);border-radius:6px;background:var(--surface-solid);color:var(--t)" />
        <select id="tp-wp-issue-severity" style="padding:6px 10px;border:1px solid var(--bd);border-radius:6px;background:var(--surface-solid);color:var(--t)">
          ${tpWpSeverities.map(s => `<option value="${s}">${s}</option>`).join('')}
        </select>
        <select id="tp-wp-issue-department" style="padding:6px 10px;border:1px solid var(--bd);border-radius:6px;background:var(--surface-solid);color:var(--t)">
          ${tpWpDepartments.map(d => `<option value="${d}">${tpEscapeHtml(d)}</option>`).join('')}
        </select>
        <dfx-button onclick="tpWpAddIssue()" data-kind="primary" data-label="添加"></dfx-button>
      </div>
    </div>
  </div>
</div>`;
}

/**
 * 缺陷单单元格展示 HTML（主表格与新增/修改/删除局部重渲染共用，保持一致）
 * 展示格式：问题单号(版本号) [严重程度] 部门；无版本号时省略括号。
 */
function tpWpIssueItemHtml(it) {
    const ver = it.version ? `(${tpEscapeHtml(it.version)})` : '';
    const title = `${tpEscapeHtml(it.issue_no)}${it.version ? `(${tpEscapeHtml(it.version)})` : ''} [${tpEscapeHtml(it.severity)}] ${tpEscapeHtml(it.department)}`;
    return `<span class="wp-issue-item" data-status="${tpEscapeHtml(it.severity)}" title="${title}">${tpEscapeHtml(it.issue_no)}${ver} <span class="wp-sev wp-sev-${tpEscapeHtml(it.severity)}">[${tpEscapeHtml(it.severity)}]</span> ${tpEscapeHtml(it.department)}</span>`;
}

/**
 * 渲染缺陷单列表（在 issue editor 中）
 */
function tpWpRenderIssueList() {
    if (!tpWpEditingIssue) return;
    const issues = (tpWpEditingIssue.issues) || [];
    const el = document.getElementById('tp-wp-issue-list');
    if (!el) return;
    if (issues.length === 0) {
        el.innerHTML = '<div style="color:var(--t2);text-align:center;padding:12px">暂无缺陷单</div>';
        return;
    }
    el.innerHTML = issues.map(it => `
        <div style="display:flex;align-items:center;gap:8px;padding:8px;border:1px solid var(--bd);border-radius:6px;margin-bottom:6px;background:var(--surface)">
            <input type="text" value="${tpEscapeHtml(it.issue_no)}" onchange="tpWpUpdateIssue(${it.id}, 'issue_no', this.value)" style="flex:1;min-width:160px;padding:4px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--surface-solid);color:var(--t)" />
            <input type="text" value="${tpEscapeHtml(it.version || '')}" placeholder="版本号" onchange="tpWpUpdateIssue(${it.id}, 'version', this.value)" style="width:120px;padding:4px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--surface-solid);color:var(--t)" />
            <select onchange="tpWpUpdateIssue(${it.id}, 'severity', this.value)" style="padding:4px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--surface-solid);color:var(--t)">
                ${tpWpSeverities.map(s => `<option value="${s}"${s === it.severity ? ' selected' : ''}>${s}</option>`).join('')}
            </select>
            <select onchange="tpWpUpdateIssue(${it.id}, 'department', this.value)" style="padding:4px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--surface-solid);color:var(--t)">
                ${tpWpDepartments.map(d => `<option value="${d}"${d === it.department ? ' selected' : ''}>${tpEscapeHtml(d)}</option>`).join('')}
            </select>
            <button class="btn outline" onclick="tpWpDeleteIssue(${it.id})" style="padding:0 12px;height:28px;color:#cf1322">删除</button>
        </div>
    `).join('');
}

/**
 * 打开周计划编辑模态框
 */
function tpWpOpenWeekPlanEditor(rowId, versionLock) {
    const row = tpWpRowsCache.find(r => r.id === rowId);
    if (!row) return;
    // version_lock 不能读内联 onclick 里那个渲染时固化的旧值：保存成功后服务端自增，
    // 而页面只更新缓存（row.version_lock）与 td.dataset，不重渲染行 → 同一行第二次保存
    // 仍带旧锁，必被 409 拒绝。所以以缓存里的最新值为准（形参保留兼容旧调用）。
    const lock = row.version_lock != null ? row.version_lock : versionLock;
    tpWpEditingWeekPlan = { rowId, versionLock: lock, weekPlanContent: row.week_plan_content || '' };
    const modal = document.getElementById('tp-wp-week-plan-editor-modal');
    const ta = document.getElementById('tp-wp-week-plan-textarea');
    if (modal && ta) {
        ta.value = row.week_plan_content || '';
        modal.style.display = 'flex';
    }
}

function tpWpCloseWeekPlanEditor() {
    const modal = document.getElementById('tp-wp-week-plan-editor-modal');
    if (modal) modal.style.display = 'none';
    tpWpEditingWeekPlan = null;
}

async function tpWpSaveWeekPlan() {
    if (!tpWpEditingWeekPlan) return;
    const ta = document.getElementById('tp-wp-week-plan-textarea');
    const content = ta ? ta.value : '';
    const { rowId, versionLock } = tpWpEditingWeekPlan;
    try {
        const res = await fetch('/api/weekly-plan/cell', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                row_id: rowId,
                version_lock: versionLock,
                week_plan_content: content,
                cells: {}
            })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `保存失败: ${res.status}`);
        }
        const json = await res.json();
        // 同步本地缓存 + DOM
        const row = tpWpRowsCache.find(r => r.id === rowId);
        if (row) {
            row.week_plan_content = content;
            row.version_lock = json.version_lock;
        }
        const td = document.querySelector(`#tp-wp-tbody-2 td.wp-week-plan-cell[data-row-id="${rowId}"]`);
        if (td) {
            td.dataset.versionLock = json.version_lock;
            const inputEl = td.querySelector('.wp-week-plan-input');
            if (inputEl) {
                inputEl.innerHTML = renderWeekPlanContentCards(content);
            }
        }
        tpWpCloseWeekPlanEditor();
    } catch (e) {
        alert(`保存异常: ${e.message}`);
    }
}

/**
 * 打开日计划编辑模态框
 */
function tpWpOpenCellEditor(rowId, dayOfWeek, versionLock) {
    const row = tpWpRowsCache.find(r => r.id === rowId);
    if (!row) return;
    const cell = (row.cells && row.cells[String(dayOfWeek)]) || {};
    const cards = Array.isArray(cell.cards) ? cell.cards : [];
    // 兼容：若 cards 为空但 day_plan 有内容，作为 [计划] 段单段文本展示
    let text;
    if (cards.length > 0) {
        text = tpSerializeCardsToWeekText(cards);
    } else {
        text = cell.day_plan ? `[计划]\n${cell.day_plan}\n\n[进展]` : '[计划]\n\n[进展]';
    }
    // 同上：用缓存里的最新 version_lock，而不是内联 onclick 固化的旧值
    const lock = row.version_lock != null ? row.version_lock : versionLock;
    tpWpEditingCell = { rowId, dayOfWeek, versionLock: lock, cards: cards, dayPlan: cell.day_plan || '' };
    const modal = document.getElementById('tp-wp-cell-editor-modal');
    const ta = document.getElementById('tp-wp-cell-textarea');
    const titleEl = document.getElementById('tp-wp-cell-editor-title');
    if (modal && ta) {
        ta.value = text;
        if (titleEl) titleEl.textContent = `编辑当日计划/进展 - ${tpWpDayNames[dayOfWeek] || ''}`;
        modal.style.display = 'flex';
    }
}

function tpWpCloseCellEditor() {
    const modal = document.getElementById('tp-wp-cell-editor-modal');
    if (modal) modal.style.display = 'none';
    tpWpEditingCell = null;
}

// ===== DFX 卡片"编辑进度"小模态 =====
let tpWpEditingDfxCard = null;

function tpWpOpenDfxCardProgressEditor(cardId) {
    if (!cardId) return;
    // 从本地缓存查找最新的 status / status_text（保存后缓存已同步，避免 onclick 闭包 stale）
    let cachedCard = null;
    if (Array.isArray(tpWpRowsCache)) {
        for (const r of tpWpRowsCache) {
            if (!Array.isArray(r.dfx_week_plan_content)) continue;
            for (const c of r.dfx_week_plan_content) {
                if (c && c.id === cardId) { cachedCard = c; break; }
            }
            if (cachedCard) break;
        }
    }
    const status = cachedCard ? (cachedCard.status || 'prog') : 'prog';
    let rawStatusText = cachedCard ? (cachedCard.status_text || '') : '';
    tpWpEditingDfxCard = { cardId };
    const modal = document.getElementById('tp-wp-dfx-progress-modal');
    if (!modal) return;
    const statusEl = document.getElementById('tp-wp-dfx-status');
    const stEl = document.getElementById('tp-wp-dfx-status-text');
    if (!statusEl || !stEl) return;
    statusEl.value = status;
    stEl.value = rawStatusText;
    tpWpToggleDfxStatusText();
    modal.style.display = 'flex';
}

function tpWpToggleDfxStatusText() {
    const statusEl = document.getElementById('tp-wp-dfx-status');
    const stEl = document.getElementById('tp-wp-dfx-status-text');
    if (!statusEl || !stEl) return;
    const isProg = statusEl.value === 'prog';
    stEl.disabled = !isProg;
    if (!isProg) stEl.value = '';
}

async function tpWpSaveDfxCardProgress() {
    if (!tpWpEditingDfxCard) return;
    const cardId = tpWpEditingDfxCard.cardId;
    const status = document.getElementById('tp-wp-dfx-status').value;
    const status_text = document.getElementById('tp-wp-dfx-status-text').value;
    try {
        const res = await fetch(`/api/test-plan/card/${cardId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status, status_text })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `保存失败: ${res.status}`);
        }
        const json = await res.json();
        // 本地刷新：找到对应 DFX 卡片 DOM，更新 status class + status_text
        const cardEl = document.querySelector(`.wp-week-plan-dfx .wp-dfx-card[data-card-id="${cardId}"]`);
        if (cardEl) {
            cardEl.className = `plan-card ${json.status} wp-dfx-card`;
            const statusEl = cardEl.querySelector('.pc-status');
            if (statusEl) {
                let txt = json.status_text || TP_DEFAULT_STATUS_TEXT[json.status] || '';
                if (json.status === 'prog' && txt && !txt.includes('◐')) txt = '◐ ' + txt;
                statusEl.textContent = txt;
            }
        }
        // 同步本地缓存（避免下次 list 拉取时 stale）
        if (Array.isArray(tpWpRowsCache)) {
            for (const r of tpWpRowsCache) {
                if (!Array.isArray(r.dfx_week_plan_content)) continue;
                for (const c of r.dfx_week_plan_content) {
                    if (c && c.id === cardId) {
                        c.status = json.status;
                        c.status_text = json.status_text;
                    }
                }
            }
        }
        tpWpCloseDfxCardProgressEditor();
    } catch (e) {
        alert(`保存异常: ${e.message}`);
    }
}

function tpWpCloseDfxCardProgressEditor() {
    const modal = document.getElementById('tp-wp-dfx-progress-modal');
    if (modal) modal.style.display = 'none';
    tpWpEditingDfxCard = null;
}

async function tpWpSaveCell() {
    if (!tpWpEditingCell) return;
    const ta = document.getElementById('tp-wp-cell-textarea');
    const text = ta ? ta.value : '';
    const { rowId, dayOfWeek, versionLock } = tpWpEditingCell;
    // 解析双段文本为 cards；解析失败提示错误并阻止保存
    let cards = [];
    try {
        cards = tpParseWeekTextToCards(text);
    } catch (e) {
        alert(`解析失败: ${e.message}`);
        return;
    }
    // cards 为空时仍允许保存（清空）
    // 派生 day_plan 文本（用于 day_plan 字段兼容）：取 [计划] 段事项名拼接
    let dayPlanText = '';
    if (cards.length > 0) {
        dayPlanText = cards.map(c => c.name || '').filter(Boolean).join('\n');
    }
    try {
        const res = await fetch('/api/weekly-plan/cell', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                row_id: rowId,
                version_lock: versionLock,
                cells: { [String(dayOfWeek)]: { day_plan: dayPlanText, cards: cards } }
            })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `保存失败: ${res.status}`);
        }
        const json = await res.json();
        const row = tpWpRowsCache.find(r => r.id === rowId);
        if (row) {
            if (!row.cells) row.cells = {};
            row.cells[String(dayOfWeek)] = { ...(row.cells[String(dayOfWeek)] || {}), day_plan: dayPlanText, cards: cards };
            row.version_lock = json.version_lock;
            // 同步该行所有单元格的 versionLock
            document.querySelectorAll(`#tp-wp-tbody-2 td.wp-day-plan-cell[data-row-id="${rowId}"]`).forEach(td => {
                td.dataset.versionLock = json.version_lock;
            });
            const wpTd = document.querySelector(`#tp-wp-tbody-2 td.wp-week-plan-cell[data-row-id="${rowId}"]`);
            if (wpTd) wpTd.dataset.versionLock = json.version_lock;
        }
        const td = document.querySelector(`#tp-wp-tbody-2 td.wp-day-plan-cell[data-row-id="${rowId}"][data-day="${dayOfWeek}"]`);
        if (td) {
            const content = cards.length > 0
                ? cards.map(card => renderCard(card, { hideOwnerAndWorkload: true })).join('')
                : (dayPlanText ? tpEscapeHtml(dayPlanText.replace(/\n/g, ' ')) : '<span class="wp-empty">点击输入</span>');
            td.innerHTML = content;
        }
        tpWpCloseCellEditor();
    } catch (e) {
        alert(`保存异常: ${e.message}`);
    }
}

/**
 * 打开缺陷单编辑模态框
 */
function tpWpOpenIssueEditor(rowId, dayOfWeek) {
    const row = tpWpRowsCache.find(r => r.id === rowId);
    if (!row) return;
    const issues = (row.issues && row.issues[String(dayOfWeek)]) || [];
    tpWpEditingIssue = { rowId, dayOfWeek, issues: issues.map(i => ({ ...i })) };
    const modal = document.getElementById('tp-wp-issue-editor-modal');
    const titleEl = document.getElementById('tp-wp-issue-editor-title');
    if (modal) {
        if (titleEl) titleEl.textContent = `缺陷单管理 - ${row.person_name} ${tpWpDayNames[dayOfWeek] || ''}`;
        modal.style.display = 'flex';
    }
    tpWpRenderIssueList();
}

function tpWpCloseIssueEditor() {
    const modal = document.getElementById('tp-wp-issue-editor-modal');
    if (modal) modal.style.display = 'none';
    tpWpEditingIssue = null;
}

async function tpWpAddIssue() {
    if (!tpWpEditingIssue) return;
    const noEl = document.getElementById('tp-wp-issue-no');
    const verEl = document.getElementById('tp-wp-issue-version');
    const sevEl = document.getElementById('tp-wp-issue-severity');
    const depEl = document.getElementById('tp-wp-issue-department');
    const issueNo = noEl ? noEl.value.trim() : '';
    const version = verEl ? verEl.value.trim() : '';
    const severity = sevEl ? sevEl.value : 'P3';
    const department = depEl ? depEl.value : '其他';
    if (!issueNo) { alert('请填写缺陷单号'); return; }
    const { rowId, dayOfWeek } = tpWpEditingIssue;
    try {
        const res = await fetch('/api/weekly-plan/issue', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ row_id: rowId, day_of_week: dayOfWeek, issue_no: issueNo, version, severity, department })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `新增失败: ${res.status}`);
        }
        const json = await res.json();
        tpWpEditingIssue.issues.push({
            id: json.id,
            issue_no: issueNo,
            version,
            severity,
            department,
            sort: 0
        });
        // 同步本地缓存
        const row = tpWpRowsCache.find(r => r.id === rowId);
        if (row) {
            if (!row.issues) row.issues = {};
            if (!row.issues[String(dayOfWeek)]) row.issues[String(dayOfWeek)] = [];
            row.issues[String(dayOfWeek)].push({
                id: json.id, issue_no: issueNo, version, severity, department, sort: 0
            });
            // 重渲染该单元格
            const td = document.querySelector(`#tp-wp-tbody-1 td.wp-issue-cell[data-row-id="${rowId}"][data-day="${dayOfWeek}"]`);
            if (td) {
                const issues = row.issues[String(dayOfWeek)];
                td.innerHTML = issues.map(it =>
                    tpWpIssueItemHtml(it)
                ).join('<br>');
            }
        }
        if (noEl) noEl.value = '';
        tpWpRenderIssueList();
    } catch (e) {
        alert(`新增异常: ${e.message}`);
    }
}

async function tpWpUpdateIssue(id, field, value) {
    if (!tpWpEditingIssue) return;
    const it = tpWpEditingIssue.issues.find(i => i.id === id);
    if (!it) return;
    const oldVal = it[field];
    it[field] = value;
    try {
        const res = await fetch(`/api/weekly-plan/issue/${id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [field]: value })
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `修改失败: ${res.status}`);
        }
        // 同步本地缓存
        const { rowId, dayOfWeek } = tpWpEditingIssue;
        const row = tpWpRowsCache.find(r => r.id === rowId);
        if (row && row.issues && row.issues[String(dayOfWeek)]) {
            const localIt = row.issues[String(dayOfWeek)].find(i => i.id === id);
            if (localIt) localIt[field] = value;
            const td = document.querySelector(`#tp-wp-tbody-1 td.wp-issue-cell[data-row-id="${rowId}"][data-day="${dayOfWeek}"]`);
            if (td) {
                const issues = row.issues[String(dayOfWeek)];
                td.innerHTML = issues.map(i =>
                    tpWpIssueItemHtml(i)
                ).join('<br>');
            }
        }
    } catch (e) {
        it[field] = oldVal;
        tpWpRenderIssueList();
        alert(`修改异常: ${e.message}`);
    }
}

async function tpWpDeleteIssue(id) {
    if (!tpWpEditingIssue) return;
    try {
        const res = await fetch(`/api/weekly-plan/issue/${id}`, { method: 'DELETE' });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `删除失败: ${res.status}`);
        }
        const idx = tpWpEditingIssue.issues.findIndex(i => i.id === id);
        if (idx >= 0) tpWpEditingIssue.issues.splice(idx, 1);
        // 同步本地缓存
        const { rowId, dayOfWeek } = tpWpEditingIssue;
        const row = tpWpRowsCache.find(r => r.id === rowId);
        if (row && row.issues && row.issues[String(dayOfWeek)]) {
            const i2 = row.issues[String(dayOfWeek)].findIndex(i => i.id === id);
            if (i2 >= 0) row.issues[String(dayOfWeek)].splice(i2, 1);
            const td = document.querySelector(`#tp-wp-tbody-1 td.wp-issue-cell[data-row-id="${rowId}"][data-day="${dayOfWeek}"]`);
            if (td) {
                const issues = row.issues[String(dayOfWeek)];
                if (issues.length === 0) {
                    td.innerHTML = '<span class="wp-empty">点击录入缺陷单</span>';
                } else {
                    td.innerHTML = issues.map(it =>
                        tpWpIssueItemHtml(it)
                    ).join('<br>');
                }
            }
        }
        tpWpRenderIssueList();
    } catch (e) {
        alert(`删除异常: ${e.message}`);
    }
}

/**
 * 周计划 sheet 专属样式
 */
function renderWeeklyStyles() {
    return `
<style>
  /* 与 DFX / Personal sheet 共用的 filter-bar / 月份下拉 / 按钮样式（避免 Weekly sheet 缺样式） */
  .tp-container .filter-bar { display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:12px 16px; background:var(--surface); border:1px solid var(--bd); border-radius:8px; margin-bottom:12px; }
  .tp-container .filter-group { display:flex; align-items:center; gap:8px; }
  .tp-container .filter-group label { font-size:12px; color:var(--t2); font-weight:600; white-space:nowrap; }
  .tp-container .btn.outline.tp-pne-label { padding:0 10px; height:32px; gap:4px; user-select:none; }
  .tp-container .tp-pne-label input[type=checkbox] { width:13px; height:13px; margin:0; cursor:pointer; vertical-align:middle; accent-color:#1677ff; }
  .tp-container .filter-group select,
  .tp-container .filter-group input { padding:0 10px; border:1px solid var(--bd); border-radius:6px; font-size:12px; outline:none; background:var(--surface-solid); color:var(--t); width:90px; min-width:90px; height:32px; box-sizing:border-box; transition:border-color .15s, box-shadow .15s; }
  .tp-container .filter-group select:focus,
  .tp-container .filter-group input:focus { border-color:var(--c); box-shadow:0 0 0 3px rgba(0,212,255,0.15); }
  .tp-container .filter-group select:hover,
  .tp-container .filter-group input:hover { border-color:rgba(0,212,255,0.4); }
  .tp-container .month-select-wrapper { position:relative; display:inline-block; vertical-align:middle; width:90px; min-width:90px; }
  .tp-container .month-select-wrapper .trigger {
    display:flex; align-items:center; justify-content:space-between; gap:6px;
    padding:0 10px; border:1px solid var(--bd); border-radius:6px;
    background:var(--surface-solid); cursor:pointer; font-size:12px;
    width:100%; min-width:0; height:32px; box-sizing:border-box;
    color:var(--t); user-select:none; transition:border-color .15s;
  }
  .tp-container .month-select-wrapper .trigger:hover { border-color:#1677ff; }
  .tp-container .month-select-wrapper .trigger .arrow { font-size:10px; color:#999; margin-left:4px; transition:transform 0.2s; }
  .tp-container .month-select-wrapper .trigger .arrow.open { transform:rotate(180deg); }
  .tp-container .month-select-wrapper .placeholder { color:#999; }
  .tp-container .month-select-wrapper .value-area { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; flex:1; min-width:0; }
  .tp-container .month-select-wrapper .sel-summary { font-size:12px; color:var(--c); white-space:nowrap; }
  .tp-container .month-select-wrapper .dropdown {
    display:none; position:absolute; top:calc(100% + 4px); left:0;
    background:var(--surface-solid); border:1px solid var(--bd); border-radius:6px;
    padding:8px; min-width:180px; z-index:100; box-shadow:0 4px 12px var(--th-bg);
  }
  .tp-container .month-select-wrapper .dropdown.open { display:block; }
  .tp-container .month-select-wrapper .option {
    display:flex; align-items:center; gap:6px; padding:4px 4px; cursor:pointer; font-size:12px; border-radius:3px; color:var(--t);
  }
  .tp-container .month-select-wrapper .option:hover { background:rgba(0,212,255,0.08); }
  .tp-container .month-select-wrapper .cb {
    width:14px; height:14px; border:1.5px solid var(--bd); border-radius:3px; display:inline-flex; align-items:center; justify-content:center; font-size:10px; flex-shrink:0;
  }
  .tp-container .month-select-wrapper .cb.checked { background:#1677ff; border-color:#1677ff; }
  .tp-container .month-select-wrapper .cb.checked::after { content:"✓"; color:#fff; font-size:10px; line-height:1; }
  .tp-container .month-select-wrapper .divider { height:1px; background:var(--bd); margin:6px 0; }
  .tp-container .month-select-wrapper .actions { display:flex; gap:6px; justify-content:flex-end; }
  .tp-container .month-select-wrapper .actions button { padding:3px 12px; border:none; border-radius:4px; font-size:12px; cursor:pointer; }
  .tp-container .month-select-wrapper .btn-confirm { background:#1677ff; color:#fff; }
  .tp-container .month-select-wrapper .btn-clear { background:var(--surface); color:var(--t2); border:1px solid var(--bd); }
  .tp-container .btn.outline {
    padding:0 14px; height:32px; border:1px solid var(--bd); border-radius:6px;
    background:transparent; color:var(--t2); font-size:12px; cursor:pointer;
    display:inline-flex; align-items:center; justify-content:center; box-sizing:border-box;
    transition:border-color .15s, color .15s;
  }
  .tp-container .btn.outline:hover { border-color:#1677ff; color:#1677ff; }
  .tp-container .tp-scroll-wrap { max-height:calc(100vh - 200px); overflow:auto; border:1px solid var(--bd); border-radius:8px; }
  /* 周计划 sheet 表格不限高，避免月度计划列内容撑高时出现表格整体垂直滚动条；
     改由 .page-container 整页滚动 */
  .tp-container .tp-scroll-wrap-wp { max-height:none; overflow:visible; }

  /* 人员多选下拉（比月份下拉更宽，含全选/全不选快捷链接） */
  .tp-container .personnel-select-wrapper { width: 110px; min-width: 110px; }
  .tp-container .personnel-select-wrapper .dropdown {
    min-width: 280px;
    max-height: 360px;
    overflow-y: auto;
    padding: 8px;
  }
  .tp-container .personnel-select-wrapper .select-all-row {
    display: flex; gap: 16px; padding: 4px 4px 6px;
    font-size: 12px;
  }
  .tp-container .personnel-select-wrapper .select-all-row .link {
    color: #1677ff; cursor: pointer;
  }
  .tp-container .personnel-select-wrapper .select-all-row .link:hover {
    text-decoration: underline;
  }
  .tp-container .personnel-select-wrapper .options-list {
    max-height: 240px; overflow-y: auto;
  }
  .tp-container .personnel-select-wrapper .option .opt-sub {
    margin-left: 6px; color: var(--t2); font-size: 11px;
  }

  /* Weekly sheet 专属样式 */
  .tp-wp-section { margin-bottom: 24px; }
  .tp-wp-section .tp-scroll-wrap { overflow: visible; max-height: none; border: none; border-radius: 0; }
  .tp-wp-section-title { font-size: 18px; font-weight: 700; margin: 14px 0 10px; color: var(--t); }
  #tp-wp-table-1, #tp-wp-table-2 { border-collapse: collapse; table-layout: fixed; width: 200%; max-width: 200%; }
  /* table-2 默认宽度 100%；有内容时按内容自适应（auto layout），最大宽度 200% */
  #tp-wp-table-2 { width: 100%; }
  #tp-wp-table-2.wp-table-content { table-layout: auto; width: auto; max-width: 200%; }
  /* 缺陷单（table-1）除"人员"外各列最大宽度减半：整体宽度由 200% 退到 100%，
     "人员"列固定 120px 不变，其余日列在 table-layout:fixed 下按比例从 ~359px 缩到 ~170px */
  #tp-wp-table-1 { width: 100%; }
  #tp-wp-table-1 th, #tp-wp-table-1 td,
  #tp-wp-table-2 th, #tp-wp-table-2 td {
    border: 1px solid var(--bd);
    padding: 6px 8px;
    vertical-align: top;
    word-break: break-word;
  }
  #tp-wp-table-1 th, #tp-wp-table-2 th {
    background: var(--th-accent);
    color: var(--on-th-accent);
    padding: 8px 6px;
    text-align: center;
    font-weight: 600;
    font-size: 13px;
    border: 1px solid var(--hover-bg-2);
    white-space: nowrap;
    position: sticky;
    top: 0;
    z-index: 5;
  }
  .wp-person-header {
    width: 120px;
    position: sticky;
    left: 0;
    z-index: 6;
  }
  /* sticky 左侧列与 sticky 顶部行交汇点需要更高 z-index */
  #tp-wp-table-1 th.wp-person-header, #tp-wp-table-2 th.wp-person-header {
    z-index: 7;
  }
  .wp-person-cell { font-weight: 600; }
  .wp-person-code { font-size: 11px; color: var(--t2); font-weight: normal; }
  .wp-issue-cell, .wp-day-plan-cell { cursor: pointer; min-width: 140px; }
  .wp-week-plan-cell { min-width: 200px; cursor: default; padding: 0; }
  .wp-week-plan-inner { display: flex; flex-direction: column; }
  .wp-week-plan-dfx {
    background: var(--surface);
    padding: 4px 6px;
    font-size: 12px; line-height: 1.5;
    color: var(--t2);
    border-bottom: 1px solid var(--bd);
  }
  /* DFX 周计划卡片在周计划列内的边距收紧 */
  .wp-week-plan-dfx .plan-card { margin: 2px 0; max-width: none; }
  /* DFX 卡片可点击编辑进度 */
  .wp-week-plan-dfx .wp-dfx-card { cursor: pointer; }
  .wp-week-plan-dfx .wp-dfx-card:hover { outline: 1px dashed var(--c); }
  /* 复用 DFX sheet 的 plan-card 卡片样式（renderDfxWeekCard 输出 plan-card，但 weekly sheet 不注入 renderStyles，
     需在此本地声明 .tp-container .plan-card 系列规则，与 DFX 页面保持一致） */
  .tp-container .plan-card {
    position:relative; display:block;
    padding:6px 10px 7px 14px; margin:4px 0;
    border-radius:8px; font-size:12px; line-height:1.45;
    background:var(--row-border);
    backdrop-filter:blur(8px); -webkit-backdrop-filter:blur(8px);
    border:1px solid var(--hover-bg-2);
    color:var(--t);
    overflow:hidden;
    transition:border-color .2s, transform .2s;
  }
  .tp-container .plan-card:hover { border-color:var(--c); transform:translateY(-1px); }
  .tp-container .plan-card::before { content:""; position:absolute; left:0; top:0; bottom:0; width:3px; border-radius:3px; }
  .tp-container .plan-card.done::before    { background:linear-gradient(var(--g),#059669); box-shadow:0 0 10px rgba(16,185,129,0.6); }
  .tp-container .plan-card.prog::before    { background:linear-gradient(var(--c),#3b82f6); box-shadow:0 0 10px rgba(0,212,255,0.6); }
  .tp-container .plan-card.block::before   { background:linear-gradient(var(--r),#dc2626); box-shadow:0 0 10px rgba(239,68,68,0.6); }
  .tp-container .plan-card.todo::before    { background:linear-gradient(var(--y),#d97706); box-shadow:0 0 10px rgba(245,158,11,0.5); }
  .tp-container .plan-card.neutral::before { background:var(--t2); opacity:.5; }
  .tp-container .plan-card.prog   { background:rgba(0,212,255,0.06); border-color:rgba(0,212,255,0.3); }
  .tp-container .plan-card.done    { background:rgba(16,185,129,0.06); border-color:rgba(16,185,129,0.3); }
  .tp-container .plan-card.block   { background:rgba(239,68,68,0.06); border-color:rgba(239,68,68,0.3); }
  .tp-container .plan-card.todo    { background:rgba(245,158,11,0.06); border-color:rgba(245,158,11,0.3); }
  .tp-container .plan-card.neutral { background:var(--surface); border-color:var(--bd); color:var(--t); }
  .tp-container .plan-card .pc-status { font-weight:700; font-size:11px; color:var(--t2); }
  .tp-container .plan-card.done   .pc-status { color:var(--g); }
  .tp-container .plan-card.prog   .pc-status { color:var(--c); }
  .tp-container .plan-card.block  .pc-status { color:var(--r); }
  .tp-container .plan-card.todo   .pc-status { color:var(--y); }
  .tp-container .plan-card.neutral .pc-status { color:var(--t); }
  .tp-container .plan-card .pc-main { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
  .tp-container .plan-card .pc-meta { display:flex; align-items:center; gap:10px; margin-top:3px; flex-wrap:wrap; }
  .tp-container .plan-card .pc-status,
  .tp-container .plan-card .pc-name,
  .tp-container .plan-card .pc-owner,
  .tp-container .plan-card .pc-workload,
  .tp-container .plan-card .pc-remark { white-space:pre-wrap; word-break:break-word; }
  .tp-container .plan-card .pc-name { color:var(--t); font-size:12px; font-weight:500; flex:1; min-width:0; }
  .tp-container .plan-card .pc-owner { color:var(--t2); font-size:10px; }
  .tp-container .plan-card .pc-workload { color:var(--t2); font-size:10px; }
  .tp-container .plan-card .pc-remark { color:var(--t2); font-size:10px; font-style:italic; opacity:.85; }
  .tp-container .plan-card .pc-version { color:var(--t2); font-size:10px; }
  .tp-container .plan-card .pc-type-tag { padding:0 5px; font-size:10px; line-height:1.4; border-radius:3px; }
  .tp-container .tag-kekao   { background:#e6f7ff; color:#1677ff; padding:1px 6px; border-radius:3px; font-size:12px; text-align:center; }
  .tp-container .tag-xingneng{ background:#f6ffed; color:#52c41a; padding:1px 6px; border-radius:3px; font-size:12px; text-align:center; }
  .tp-container .tag-wending { background:#fff7e6; color:#fa8c16; padding:1px 6px; border-radius:3px; font-size:12px; text-align:center; }
  .tp-container .tag-daqunji { background:#eaf2fa; color:#1f5c99; padding:1px 6px; border-radius:3px; font-size:12px; text-align:center; }
  .wp-week-plan-input {
    padding: 4px 8px;
    font-size: 13px; line-height: 1.5;
    cursor: pointer;
    white-space: normal; word-break: break-all; overflow-wrap: anywhere;
    min-height: 24px;
  }
  .wp-week-plan-input:hover { background: rgba(0,212,255,0.06); }
  .wp-month-plan-cell { background: var(--surface); min-width: 200px; }
  .wp-month-plan-inner { padding: 4px 8px; font-size: 12px; line-height: 1.5; }
  .wp-month-plan-okr { white-space: pre-wrap; word-break: break-all; }
  .wp-month-plan-version { margin-top: 4px; display: flex; flex-direction: column; gap: 2px; }
  .wp-month-plan-version .pp-version-item {
    display: block; border-left: 2px solid var(--bd); padding: 0 4px 0 6px;
    white-space: normal; word-break: break-all; overflow-wrap: anywhere;
  }
  .wp-month-plan-version .pp-version-item[data-status="done"]  { border-left-color:#52c41a; }
  .wp-month-plan-version .pp-version-item[data-status="prog"]  { border-left-color:#1677ff; }
  .wp-month-plan-version .pp-version-item[data-status="block"] { border-left-color:#ff4d4f; }
  .wp-month-plan-version .pp-version-item[data-status="todo"]  { border-left-color:#bfbfbf; }
  .wp-empty { color: var(--t3, #98a1ab); font-size: 12px; }
  .wp-issue-item { display: inline-block; padding: 2px 0; font-size: 12px; }
  .wp-sev { font-weight: 600; padding: 0 2px; }
  .wp-sev-P1 { color: #cf1322; }
  .wp-sev-P2 { color: #d46b08; }
  .wp-sev-P3 { color: #096dd9; }
  .wp-sev-P4 { color: var(--t2); }
</style>`;
}
