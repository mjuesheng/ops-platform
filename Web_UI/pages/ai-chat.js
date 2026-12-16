/**
 * AI 会话页面 —— 复用 shenma cloud proxy 读写用户运行时的会话
 *
 * 后端 Service/dfx_platform/ai_session.js 已做代理，本页只负责：
 *   - 列会话 / 建会话 / 选会话
 *   - 轮询消息 / 发消息
 *   - 展示运行时状态 + 跳转 shenma 会话页
 */

let aichatSessions = [];
let aichatCurrentCid = null;
// 会话列表的搜索词（标题 / 会话 ID / 目录），只影响渲染和全选，不改已选会话
let aichatSessionQuery = '';
// 批量删除：点「批量操作」进入选择态，每行才出现勾选框。
// 勾父会话时子会话强制一起勾上（见 aichatTogglePick），
// 删除时的父子展开仍由后端做，前端不重复实现一遍。
let aichatBatchMode = false;
const aichatBatchSelected = new Set();
// 已加载的消息（升序）。首次打开只拉最新一页，向上滚动时把更早的一页拼到前面。
// 不能用 DOM 当唯一真相：reconcile 按位置对齐，往前插会让位置串位。
let aichatLoadedMessages = [];
let aichatHasMoreHistory = false;
let aichatLoadingHistory = false;
// 每页条数 / 首次加载条数：由设备侧 limit 参数控制，取最新 N 条
const AICHAT_PAGE_SIZE = 10;
let aichatEventSource = null;
// 断线后延迟重连的句柄。销毁/切换会话时必须能取消，否则回调会在页面外重建 SSE
let aichatReconnectTimer = null;
// 页面已销毁：重连回调看到它就不再重建事件流
let aichatDestroyed = false;
let aichatTypeRaf = null;
let aichatPinnedCid = null;  // 本端刚新建的会话，列表里固定排最前
let aichatBootLoad = null;   // 页面启动时 runtime→workspaces→sessions 那条链
// 跳转带进来的目标会话 id：列表加载完后不要先自动选"最近活跃"，
// 由 aichatApplyPending 精确选中它（见 aichatLoadSessions）
let _aichatPendingThread = null;
let aichatRuntime = null;
let aichatSessionsDirectory = '';
// 事件流推来的会话实时状态：cid -> 'busy' | 'idle'。
// 设备列表接口里的 state/status 是创建时写死的（stop 过永远返回 "stopped"），
// 只有事件流知道它其实在跑，所以这里按会话记一份并优先展示。
const aichatLiveStates = new Map();

// 被收起子会话的主会话 id。默认展开——新出现的巡检会话带着子会话，先看到全部更有用。
// 折叠状态用"已展开"集合表达，默认全部收起：会话动辄几十个，
// 打开就看到一片子会话挤在一起，比收起更难找东西。
const aichatExpandedParents = new Set();

/**
 * 标签切换：助手对话 / 运行时会话。
 * 运行时会话是按需加载的——第一次切过去才拉列表，避免进页面就打两个外部接口。
 */
function aiSwitchTab(tab) {
    const name = tab === 'runtime' ? 'runtime' : 'assistant';
    document.querySelectorAll('.ai-tab').forEach(btn => {
        const on = btn.dataset.aiTab === name;
        btn.classList.toggle('is-active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('.ai-pane').forEach(pane => {
        pane.hidden = pane.dataset.aiPane !== name;
    });
    document.querySelectorAll('.ai-toolbar-group').forEach(group => {
        group.hidden = group.dataset.aiPane !== name;
    });
    aiState.activeTab = name;
    // 标签写进地址栏，刷新/前进后退能回到同一个标签（replaceState 不产生历史记录）。
    // **必须保留原有其它参数**：从审核弹窗新开标签页带进来 thread/prompt/anomaly，
    // 早先这里直接重写成 `?tab=runtime`，参数当场被抹掉，跳过来只能落到
    // 最近活跃会话上——"跳过去能不能定位到对应会话"就栽在这一行。
    if (typeof location !== 'undefined' && typeof history !== 'undefined'
        && location.hash.replace(/^#\//,'#').split('?')[0] === '#ai-assistant') {
        const base = typeof currentPage === 'string' && currentPage ? currentPage : 'ai-assistant';
        // 其它参数原样保留（跳转带进来的 thread/prompt 等，由
        // aichatStripPendingParams 在消费后统一摘掉）
        const q = new URLSearchParams(location.hash.split('?')[1] || '');
        q.set('tab', name);
        const hash = `#${base}?${q.toString()}`;
        if (location.hash !== hash) window.ConsoleRouter.replaceTab(hash);
    }
    if (name === 'runtime') initRuntimeSessionPane();
}

const RT_SIDEBAR_W_KEY = 'rt.sidebarWidth';
const RT_SIDEBAR_MIN = 200;

/** 把左栏宽度写进布局变量，主区跟着自适应。 */
function aichatSetSidebarWidth(w) {
    const layout = document.querySelector('.rt-layout');
    if (!layout) return;
    layout.style.setProperty('--rt-sidebar-w', `${Math.round(w)}px`);
}

/** localStorage 在无痕模式/被禁用时会抛，读不到就当没存过。 */
function aichatSavedSidebarWidth() {
    try {
        const n = parseInt(localStorage.getItem(RT_SIDEBAR_W_KEY) || '', 10);
        return Number.isFinite(n) && n > 0 ? n : 0;
    } catch (_) {
        return 0;
    }
}

function aichatRememberSidebarWidth(w) {
    try {
        localStorage.setItem(RT_SIDEBAR_W_KEY, String(Math.round(w)));
    } catch (_) {
        // 存不了就只在本次会话生效，不影响功能
    }
}

/**
 * 左栏宽度可拖拽。
 *
 * 手柄绝对定位在两栏之间的空隙上，拖动只改 `--rt-sidebar-w` 变量，
 * 主区按 1fr 自动让位。宽度记在 localStorage，下次进来还是这个宽度；
 * 双击恢复默认，聚焦后方向键也能调（手柄是 role=separator，可 Tab 到）。
 */
function aichatInitSidebarResize() {
    const layout = document.querySelector('.rt-layout');
    const handle = document.getElementById('rt-resizer');
    if (!layout || !handle || handle._rtBound) return;
    handle._rtBound = true;

    const sidebar = layout.querySelector('.rt-sidebar');
    const saved = aichatSavedSidebarWidth();
    if (saved) aichatSetSidebarWidth(saved);

    const clamp = (w) => {
        // 上限取布局宽度的 60%：再宽就把右侧对话区挤没了
        const rect = layout.getBoundingClientRect();
        const max = Math.max(RT_SIDEBAR_MIN, Math.floor(rect.width * 0.6));
        return Math.min(max, Math.max(RT_SIDEBAR_MIN, w));
    };

    // 当前宽度以变量为准（它就是刚写下去的值），没写过再量实际布局。
    // 直接读 getBoundingClientRect 会在拖动/连按方向键时读到旧值。
    const currentWidth = () => {
        const v = parseInt(layout.style.getPropertyValue('--rt-sidebar-w'), 10);
        if (Number.isFinite(v) && v > 0) return v;
        return sidebar ? sidebar.getBoundingClientRect().width : 240;
    };

    let dragging = false;
    let startX = 0;
    let startW = 0;

    const onMove = (e) => {
        if (!dragging) return;
        // 用相对起点的位移算，按住手柄边缘时宽度不会先跳一下
        aichatSetSidebarWidth(clamp(startW + (e.clientX - startX)));
    };
    const onUp = () => {
        if (!dragging) return;
        dragging = false;
        document.body.classList.remove('rt-resizing');
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        const w = currentWidth();
        if (w) aichatRememberSidebarWidth(w);
    };

    handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        dragging = true;
        startX = e.clientX;
        startW = currentWidth();
        document.body.classList.add('rt-resizing');
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
    });

    handle.addEventListener('dblclick', () => {
        layout.style.removeProperty('--rt-sidebar-w');
        try { localStorage.removeItem(RT_SIDEBAR_W_KEY); } catch (_) { /* ignore */ }
    });

    handle.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const next = clamp(currentWidth() + (e.key === 'ArrowRight' ? 16 : -16));
        aichatSetSidebarWidth(next);
        aichatRememberSidebarWidth(next);
    });
}

/** 运行时面板首次进入才初始化，之后切回保留已有状态 */
function initRuntimeSessionPane() {
    // 重新进入页面：恢复重连资格（连接由选会话/发消息时按需重建）
    aichatDestroyed = false;
    aichatWatchTheme();
    aichatInitSidebarResize();
    const input = document.getElementById('aichat-input');
    if (input && !input._aichatBound) {
        input._aichatBound = true;
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                aichatSend();
            }
        });
        // textarea 不会自己随内容长高：不重置高度的话，Shift+Enter 换的行
        // 全被压在 42px 里，看着还是一行，用户以为换行没生效。
        // 每次输入先把高度压回 auto 再按 scrollHeight 撑开（CSS 的
        // min-height / max-height 兜住上下限，超过 max 就滚动）。
        const autosize = () => {
            input.style.height = 'auto';
            input.style.height = `${input.scrollHeight}px`;
        };
        input.addEventListener('input', autosize);
        // 发送后清空内容，也要把高度收回去，否则留下一个空的大框
        input._aichatResetHeight = () => {
            input.style.height = '';
        };
        autosize();
    }
    if (!aiState.runtimeLoaded) {
        aiState.runtimeLoaded = true;
        // 先拉工作区列表并自动选中，再拉会话（会话要带 workspace_agent_id）
        // （列表里会据此决定要不要自动选中一个就绪的工作区）
        //
        // 存到 aichatBootLoad：从审核弹窗跳进来时，"选哪个会话"必须等这条
        // 链走完再定，否则两边同时拉列表，会先按无工作区的空结果误选
        // 一个会话，再被改写——用户看到列表闪一下选中变了。
        aichatBootLoad = aichatLoadRuntime()
            .then(() => aichatLoadWorkspaces())
            .then(() => aichatLoadSessions());
    }
}

/**
 * 旧 #ai-chat 页面的入口。页面已并入 #ai-assistant，nav.js 里
 * 注册的是 ai-assistant.js 的 initAIAssistantPage，**这个函数不再被调用**。
 *
 * 留着只为兼容仍写 `onclick="initAIChatPage()"` 的旧调用点；带过来的
 * 会话/提示词参数由 initAIAssistantPage 统一消费——往这里加逻辑不会
 * 生效，别再加了。
 */
function initAIChatPage() {
    aiSwitchTab('runtime');
}

/**
 * 一次性跳转参数消费后从 hash 里去掉，保留当前标签，并把本次跳转的来源
 * （src=el 等）一并清掉——`pageParams` 里绝不能留着旧的 src：消费完之后
 * `initAIAssistantPage` 还会被 hashchange / 二次进入再调一次，如果
 * `aichatPendingFromUrl` 仍读到 `src=el`（或有 thread 但无 src），
 * 它会把这次"普通进入"当成经验维护跳转，走进会回写会话 id 的定位逻辑。
 */
function aichatStripPendingParams() {
    if (typeof location === 'undefined' || typeof history === 'undefined') return;
    const name = location.hash.replace(/^#\//,'#').split('?')[0];
    if (name !== '#ai-assistant') return;
    const q = new URLSearchParams(location.hash.split('?')[1] || '');
    if (!q.has('thread') && !q.has('prompt') && !q.has('anomaly') && !q.has('src')) return;
    q.delete('thread');
    q.delete('prompt');
    q.delete('anomaly');
    q.delete('src');
    if (!q.get('tab')) q.set('tab', 'runtime');
    window.ConsoleRouter.replaceTab(`#ai-assistant?${q.toString()}`);
    // pageParams 是 nav 自己维护的内存副本，不随 history 变化，必须单独去掉：
    // 否则下一次 initAIAssistantPage 仍从 pageParams 读到旧的 src/thread。
    if (typeof pageParams !== 'undefined' && pageParams) pageParams['ai-assistant'] = {};
}

/** 读 URL 里带过来的会话/提示词参数；没有就返回 null。 */
function aichatPendingFromUrl() {
    const p = (typeof getPageParams === 'function') ? getPageParams('ai-assistant') : {};
    const threadId = p.thread || null;
    const text = p.prompt || '';
    // src=el（经验维护）/ src=sc（专项检查修改）是"本次要用对应维护会话"的
    // 读完立刻从 pageParams 里摘掉 src：`aiSwitchTab` 切标签时会把整串参数
    // 写回 hash，若 src 还留着，用户在这个页面上再点左栏其它会话会被当成
    // 又一次维护跳转。hash 侧由 aichatStripPendingParams 清，这里清内存副本。
    const source = p.src === 'el' ? 'el' : (p.src === 'sc' ? 'sc' : null);
    if (source) delete p.src;
    if (!threadId && !text && !source) return null;
    return {
        threadId,
        text,
        anomalyId: p.anomaly || null,
        label: p.anomaly ? `审核异常 #${p.anomaly}` : '',
        source,
    };
}

// 维护跳转的会话固定名称：经验/专项检查各一条。
// 跳转时按名称**完全匹配**定位，没有就新建；不再用浏览器本地缓存记会话 ID —
// 换端、清缓存、换工作区后本地键会失效，表现为"跳过去落到别的会话"。
// 注意「运维经验修改」这个名称后端 experience_draft_ai.js 也在用。
const EXPERIENCE_SESSION_TITLE = '运维经验修改';
const SPECIAL_CHECK_SESSION_TITLE = '专项检查修改';

// 同一份跳转参数只消费一次。
// nav 首次挂载和随后的 hashchange 都可能调用 initAIAssistantPage，
// 不加锁会新建两个空会话、弹两次同样的提示。
let _aichatPendingToken = null;

async function aichatApplyPending(pending) {
    const source = pending.source || null;
    const token = `${pending.threadId || ''}|${(pending.text || '').length}|${pending.anomalyId || ''}|${source || ''}`;
    if (_aichatPendingToken === token) return;
    _aichatPendingToken = token;

    // 先把提示词落进输入框，**与后面定位会话的结果无关**：
    // 定位失败、运行时没就绪，人至少还能看到并复制这段要问的话。
    // 早先把它写在最后，任何一步 alert 或中断都会让输入框空着。
    fillAichatInput(pending.text);
    // 在会话列表拉回来之前就把目标告诉列表加载逻辑：
    // 它看到这个值就不会擅自选"最近活跃会话"
    _aichatPendingThread = source ? null : (pending.threadId || null);

    try {
        if (source) {
            // 经验库/专项检查页的修改跳转：按固定名称找那一条维护会话。
            // 名称完全匹配，避免把"运维经验修改-副本"或最近活跃的巡检会话
            // 误当成维护会话。
            const wantTitle = source === 'sc'
                ? SPECIAL_CHECK_SESSION_TITLE
                : EXPERIENCE_SESSION_TITLE;
            // 会话列表按工作区过滤，等启动加载链拉回来再找；
            // 自己再拉会和它并发，两边写同一份 aichatSessions / aichatCurrentCid。
            if (aichatBootLoad) await aichatBootLoad;
            else await aichatLoadSessions();
            if (!aichatSessions.length && !aichatWorkspaceAgentId) {
                alert('当前没有已就绪的工作区，无法列出会话。\n'
                    + '修改提示词已放在输入框，初始化工作区后可直接发送。');
                return;
            }
            const hit = aichatSessions.find(s => String(s.title || '') === wantTitle);
            const hitCid = hit ? aichatSessionCid(hit) : null;
            if (hitCid) {
                aichatSelectSession(hitCid);
                aichatHighlightSession(hitCid);
                return;
            }
            // 没有维护会话就新建，不再弹确认框——"点让 AI 修改"本身就是明确意图
            const created = await aichatNewSession({ title: wantTitle });
            if (!created) {
                alert('新建会话失败，修改提示词已留在输入框，可手动新建后直接发送。');
            }
            return;
        }
        if (pending.threadId) {
            // 会话列表是按工作区过滤的，必须等工作区加载完、列表拉回来再选中，
            // 否则 aichatRenderSessions 会把选中项标错。
            // 复用页面启动时那条加载链而不是自己再拉一次：自己拉会和它并发，
            // 两边写同一个 aichatSessions / aichatCurrentCid，先回的那个赢。
            if (aichatBootLoad) await aichatBootLoad;
            else await aichatLoadSessions();
            if (!aichatSessions.length && !aichatWorkspaceAgentId) {
                // 没有就绪工作区时会话根本拉不到，这不是"会话不存在"，
                // 不能让人误以为是原会话被清理了。
                alert('当前没有已就绪的工作区，无法列出会话。\n'
                    + '审核提示词已放在输入框，初始化工作区后可直接发送。');
                return;
            }
            const hit = aichatSessions.some(s => aichatSessionCid(s) === pending.threadId);
            if (hit) {
                aichatSelectSession(pending.threadId);
                aichatHighlightSession(pending.threadId);
                return;
            }
            // 定位失败必须说出来，不能默默落到"最近活跃会话"上——
            // 那样人会把另一个会话当成本次审核的原会话。
            // 经验/专项检查维护跳转不走这里：它们按名称定位，找不到直接新建。
            const msg = `找不到会话 ${pending.threadId}。\n\n`
                + '可能它已不在当前工作区、或已被平台清理。\n'
                + '将新建一个空会话：AI 看不到原始排查过程，只能依据提示词里带的'
                + '诊断摘要、证据链和环境信息回答。\n\n'
                + '提示词已填在输入框，新建后不会自动发送。是否现在新建？';
            const go = confirm(msg);
            if (!go) {
                showToast('已保留提示词，可在左侧手动新建会话后发送', 'info');
                return;
            }
            const created = await aichatNewSession();
            if (!created) {
                alert('新建会话失败，提示词已留在输入框，可手动新建后直接发送。');
            }
        } else {
            // 没有原会话就建一个——但**先说清楚为什么**再建。
            // 审核场景本就没有"原会话"，用审核措辞，不要套用经验维护的说法。
            const msg = '本次审核没有可复用的原会话（这条检查不是平台下发的）。\n\n'
                + '将新建一个空会话：AI 看不到原始排查过程，只能依据提示词里的'
                + '诊断摘要、证据链和环境信息回答。\n\n'
                + '提示词已填在输入框，新建后不会自动发送。是否现在新建？';
            const go = confirm(msg);
            if (!go) {
                showToast('已保留提示词，可在左侧手动新建会话后发送', 'info');
                return;
            }
            const created = await aichatNewSession();
            if (!created) {
                alert('新建会话失败，提示词已留在输入框，可手动新建后直接发送。');
            }
        }
    } catch (err) {
        alert('打开审核会话失败: ' + err.message);
    } finally {
        // 用完了必须清掉：留着它会让之后每次刷新列表都"不自动选中"，
        // 右侧消息区一直是空的。
        _aichatPendingThread = null;
    }
}

/** 把提示词填进输入框并触发自适应高度。 */
function fillAichatInput(text) {
    const input = document.getElementById('aichat-input');
    if (!input) return;
    input.value = text || '';
    input.dispatchEvent(new Event('input'));
    input.focus();
}

/**
 * 在会话列表里把目标会话高亮一下并滚进视口。
 *
 * 会话多的时候，选中态在列表里可能落在屏幕外，人看不出"是不是这条"。
 * 这里只是在已选中的项上闪一下，数据仍是 aichatCurrentCid 那套唯一来源。
 */
function aichatHighlightSession(cid) {
    const el = document.querySelector(`#aichat-session-list [data-cid="${CSS.escape(String(cid))}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    el.classList.remove('is-arrived');
    // 强制重排，让同名动画能重播（否则第二次进来不会闪）
    void el.offsetWidth;
    el.classList.add('is-arrived');
}

/** 页面销毁（nav.js 的 destroyAIChat 包装调用） */
function destroyAIChatPage() {
    // 先落标志再关连接：待执行的 3s 重连回调据此直接放弃
    aichatDestroyed = true;
    aichatCloseEvents();
    if (aichatTypeRaf) {
        cancelAnimationFrame(aichatTypeRaf);
        aichatTypeRaf = null;
    }
    aichatSetGenerating(false);
}

// ==================== 运行时状态 ====================

/** 运行时状态徽标：状态与配色一起管，避免散落 style.color */
const AICHAT_RUNTIME_KIND = { idle: 'is-idle', ok: 'is-ok', warn: 'is-warn', error: 'is-error' };

function aichatSetRuntimeStatus(kind, text) {
    const el = document.getElementById('aichat-runtime-status');
    if (!el) return;
    el.className = `ai-runtime-pill ${AICHAT_RUNTIME_KIND[kind] || 'is-idle'}`;
    el.textContent = text;
}

// ==================== codex 连接自愈 ====================
//
// cs-bridge 的 stdout 读取循环一断，codex 的所有会话都不可用，但会话列表
// 接口会降级成 200（只返回 live threads），页面只会"历史变少"——用户看不
// 出来发生了什么。进页面/刷新时探一次活，断开就由平台后台重启执行机 agent；
// 恢复要等 app-server 起来，页面必须显示进度，否则用户以为数据丢了。
const AICHAT_CODEX_POLL_MS = 3000;
const AICHAT_CODEX_POLL_MAX = 20;
let _aichatCodexWatchTimer = null;
let _aichatCodexWatchCount = 0;
let _aichatCodexBannerTimer = null;

function aichatShowCodexBanner(kind, text, autoHideMs) {
    const el = document.getElementById('aichat-codex-banner');
    if (!el) return;
    if (_aichatCodexBannerTimer) {
        clearTimeout(_aichatCodexBannerTimer);
        _aichatCodexBannerTimer = null;
    }
    el.className = `rt-codex-banner is-${kind}`;
    el.textContent = text;
    el.hidden = false;
    if (autoHideMs) _aichatCodexBannerTimer = setTimeout(() => aichatHideCodexBanner(), autoHideMs);
}

function aichatHideCodexBanner() {
    if (_aichatCodexBannerTimer) {
        clearTimeout(_aichatCodexBannerTimer);
        _aichatCodexBannerTimer = null;
    }
    const el = document.getElementById('aichat-codex-banner');
    if (!el) return;
    el.hidden = true;
    el.textContent = '';
}

function aichatStopCodexWatch() {
    if (_aichatCodexWatchTimer) {
        clearTimeout(_aichatCodexWatchTimer);
        _aichatCodexWatchTimer = null;
    }
    _aichatCodexWatchCount = 0;
}

/** 进页面 / 刷新时探活；断开时平台已在后台恢复，这里负责告知并轮询结果。 */
async function aichatCheckCodexHealth() {
    if (_aichatCodexWatchTimer) return;
    let data = null;
    try {
        const resp = await fetch('/api/ai/sessions/codex-status' + aichatWsQuery());
        if (!resp.ok) return;
        data = await resp.json();
    } catch (_) {
        return; // 探活失败不打扰用户：会话列表本身可能仍然可用
    }
    if (data && data.recovering) aichatWatchCodexRecovery();
}

function aichatWatchCodexRecovery() {
    if (_aichatCodexWatchTimer) return;
    _aichatCodexWatchCount = 0;
    aichatShowCodexBanner('warn', 'codex 连接异常，平台正在自动重启执行机 agent（约 1 分钟内）。'
        + '恢复期间会话历史可能显示不全，请稍候…');
    const tick = async () => {
        _aichatCodexWatchCount += 1;
        let data = null;
        try {
            const resp = await fetch('/api/ai/sessions/codex-status' + aichatWsQuery());
            if (resp.ok) data = await resp.json();
        } catch (_) { /* 网络抖动，继续轮询 */ }
        if (data && data.alive) {
            aichatStopCodexWatch();
            aichatShowCodexBanner('ok', 'codex 连接已恢复，正在刷新会话列表…');
            await aichatLoadSessions();
            setTimeout(() => aichatHideCodexBanner(), 4000);
            return;
        }
        if (_aichatCodexWatchCount >= AICHAT_CODEX_POLL_MAX) {
            aichatStopCodexWatch();
            aichatShowCodexBanner('error', 'codex 连接自动恢复未成功。请稍后点「刷新」重试；'
                + '若持续失败，请联系管理员检查执行机。');
            return;
        }
        _aichatCodexWatchTimer = setTimeout(tick, AICHAT_CODEX_POLL_MS);
    };
    _aichatCodexWatchTimer = setTimeout(tick, AICHAT_CODEX_POLL_MS);
}

/**
 * 我的工作区绑定概况（用于"在CSC-Codex工作流web打开"的跳转链接）。
 *
 * 没有"默认运行时"了：这里只取一个**已就绪**的绑定当跳转目标，
 * 选了工作区就用那个，没选就用列表里第一个就绪的。
 */
async function aichatLoadRuntime() {
    try {
        const resp = await fetch('/api/ai/sessions/runtime');
        const data = await resp.json();
        const list = (data.runtimes || []).filter(r => r.init_status === 'ok');
        const chosen = aichatWorkspaceAgentId
            ? list.find(r => String(r.workspace_agent_id) === String(aichatWorkspaceAgentId))
            : null;
        aichatRuntime = chosen || list[0] || null;
        if (!aichatRuntime) {
            aichatSetRuntimeStatus('warn', '未初始化 · 请先在设置页初始化一个工作区');
        }
    } catch (err) {
        aichatSetRuntimeStatus('error', '工作区状态获取失败');
    }
}

function aichatOpenInShenma() {
    if (!aichatRuntime || !aichatRuntime.session_url) {
        alert('暂无可用运行时，请先初始化 csc');
        return;
    }
    window.open(aichatRuntime.session_url, '_blank');
}

// ==================== 审批记录（跟随会话） ====================

function aichatClosePermissions() {
    const modal = document.getElementById('perm-records-modal');
    if (modal) modal.classList.remove('show');
}

function aichatPermTime(ms) {
    const n = Number(ms);
    if (!n) return '';
    return new Date(n).toLocaleString('zh-CN', { hour12: false });
}

function aichatPermDecision(d) {
    // shenma 页面按钮实际下发 always/once；accept* 是早期配置的兼容写法
    if (d === 'always' || d === 'acceptForSession') return '本会话始终允许';
    if (d === 'once' || d === 'accept') return '只允许一次';
    if (d === 'reject') return '拒绝';
    return d || '';
}

async function aichatShowPermissions() {
    const cid = aichatCurrentCid;
    if (!cid) {
        alert('请先选择一个会话');
        return;
    }
    const modal = document.getElementById('perm-records-modal');
    const body = document.getElementById('perm-records-body');
    const hint = document.getElementById('perm-records-hint');
    if (!modal || !body) return;
    body.innerHTML = '<div class="sc-empty">加载中…</div>';
    if (hint) hint.textContent = '';
    modal.classList.add('show');
    try {
        const resp = await fetch(`/api/ai/sessions/${encodeURIComponent(cid)}/permissions`, {
            credentials: 'include',
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        const list = data.permissions || [];
        if (!list.length) {
            body.innerHTML = '<div class="sc-empty">这个会话还没有权限审批记录</div>';
            return;
        }
        body.innerHTML = `<table class="perm-table">
            <thead><tr><th>时间</th><th>类型</th><th>命令 / 请求</th><th>结果</th></tr></thead>
            <tbody>${list.map(p => `<tr>
                <td class="perm-time">${aichatEsc(aichatPermTime(p.asked_at))}</td>
                <td>${aichatEsc(p.tool || '')}</td>
                <td><code class="perm-cmd">${aichatEsc(p.command || '')}</code></td>
                <td><span class="perm-badge">${aichatEsc(aichatPermDecision(p.decision))}</span>
                    <span class="perm-src">${p.source === 'manual' ? '人工' : '自动'}</span></td>
            </tr>`).join('')}</tbody>
        </table>`;
        if (hint) hint.textContent = `共 ${list.length} 条；删除会话时会一并删除`;
    } catch (e) {
        body.innerHTML = `<div class="sc-empty">加载失败：${aichatEsc(e.message)}</div>`;
    }
}

// ==================== 会话列表 ====================

async function aichatLoadSessions() {
    const listEl = document.getElementById('aichat-session-list');
    if (!listEl) return;
    listEl.innerHTML = '<div class="rt-loading">加载中...</div>';
    try {
        const resp = await fetch('/api/ai/sessions' + aichatWsQuery());
        const data = await resp.json();
        if (!resp.ok) {
            aichatSessions = [];
            if (data.code === 'DEVICE_OFFLINE') aichatSetRuntimeStatus('error', '执行机离线');
            listEl.innerHTML = `<div class="rt-empty">${aichatEsc(data.error || '加载失败')}</div>`;
            return;
        }
        aichatSessions = aichatNormalizeSessions(data);
        aichatSessionsDirectory = (data && data.directory) || '';
        // 列表能拉通就说明执行机在线：把之前 DEVICE_OFFLINE 留下的「执行机离线」红标复位，
        // 否则执行机恢复后要刷新整页才会变回来。
        aichatSetRuntimeStatus('ok', '执行机在线');
        // 进页面时还没收到任何事件，但设备那个 state 字段不可信（实测跑完一轮仍是
        // "stopped"），所以没被事件流见证过的会话一律不显示状态，等事件来了再说。
        for (const s of aichatSessions) {
            const cid = aichatSessionCid(s);
            if (cid && !aichatLiveStates.has(cid)) aichatLiveStates.set(cid, 'idle');
        }
        aichatRenderSessions();
        // 首次进入且当前没有选中会话时，自动落到最近活跃的那个：
        // 否则右侧消息区是空的，看起来像"没有窗口"
        //
        // 但带 pending.threadId 进来（从审核弹窗跳转）时不要先选：
        // 目标会话就在这个列表里，先落"最近活跃"会让消息区先加载另一个
        // 会话、再被切走，用户看到闪一下，也容易以为审错了会话。
        // 交给 aichatApplyPending 精确选中。
        if (!aichatCurrentCid && aichatSessions.length && !_aichatPendingThread) {
            aichatSelectSession(aichatSessionCid(aichatOrderSessions(aichatSessions)[0]));
        }
        // 列表返回 200 不代表 codex 活着：连接断开时 thread/list 只返回 live
        // threads。单独探一次，断开时页面显示恢复进度。
        aichatCheckCodexHealth();
    } catch (err) {
        aichatSessions = [];
        listEl.innerHTML = `<div class="rt-empty">加载失败：${aichatEsc(err.message)}</div>`;
    }
}

/**
 * 只刷新标题，不整段重绘列表。
 *
 * 设备在首条消息发出后会自动把标题从 "New session - <时间>" 换成内容摘要，
 * 但平台的列表是进页面时拉的，不重拉就一直是旧标题。这里静默重拉一次并
 * 就地更新标题文本——不显示"加载中"、不重建 DOM，避免列表闪烁和选中态丢失。
 */
async function aichatRefreshSessionTitles() {
    try {
        const resp = await fetch('/api/ai/sessions' + aichatWsQuery());
        if (!resp.ok) return;
        const data = await resp.json();
        const fresh = aichatNormalizeSessions(data);
        aichatSessions = fresh;
        aichatRenderSessions();
    } catch (_) {
        /* 标题刷新失败不影响对话本身，静默 */
    }
}

/**
 * 设备返回的会话集合有三种形态，必须都认：
 *   1. 顶层数组 [ {...} ]
 *   2. { conversations: [...] } / { sessions: [...] }
 *   3. 平台加了 directory 字段后仍是数组，但 JSON 化后形如 { "0": {...}, "1": {...}, directory }
 * 第 3 种不是真正的数组，Array.isArray 为 false，早期写法会把它当成空列表。
 */
function aichatNormalizeSessions(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    const wrapped = data.conversations || data.sessions;
    if (Array.isArray(wrapped)) return wrapped;
    return Object.keys(data)
        .filter(k => /^\d+$/.test(k))
        .sort((a, b) => Number(a) - Number(b))
        .map(k => data[k])
        .filter(s => s && typeof s === 'object');
}

function aichatSessionCid(s) {
    return s.id || s.session_id || s.cid;
}

function aichatSessionTitle(s) {
    const cid = aichatSessionCid(s);
    return s.title || s.name || s.directory || cid;
}

/** 会话搜索匹配：标题、会话 ID、工作目录任意一项包含即可。 */
function aichatSessionMatchesQuery(s, q) {
    if (!q) return true;
    const text = [aichatSessionTitle(s), aichatSessionCid(s), s.directory || s.cwd || '']
        .filter(Boolean).join('\n').toLowerCase();
    return text.includes(q);
}

/**
 * 按搜索词过滤分组：父会话命中就留下整组；父没命中但子会话命中时，
 * 只留下命中的子会话（并把父会话强制展开，否则命中项藏在收起的分组里看不见）。
 */
function aichatFilterGroups(groups, q) {
    if (!q) return groups;
    return groups.map(g => {
        const headMatch = aichatSessionMatchesQuery(g.session, q);
        const children = headMatch ? g.children : g.children.filter(c => aichatSessionMatchesQuery(c, q));
        return { session: g.session, children, headMatch, matched: headMatch || children.length > 0 };
    }).filter(g => g.matched);
}

/** 当前筛选结果里的会话（含收起的子会话），供"全选当前列表"和计数使用。 */
function aichatFilteredSessions() {
    const q = (aichatSessionQuery || '').trim().toLowerCase();
    const groups = aichatFilterGroups(
        aichatGroupSessions(aichatOrderSessions(aichatSessions)), q);
    const out = [];
    for (const g of groups) {
        out.push(g.session);
        out.push(...g.children);
    }
    return out;
}

function aichatOnSessionSearch(value) {
    aichatSessionQuery = String(value || '');
    aichatRenderSessions();
}

/** Esc 和输入框右侧的 × 都走这里：清空并保持焦点，方便继续输入 */
function aichatClearSessionSearch() {
    const el = document.getElementById('aichat-session-search');
    if (el) {
        el.value = '';
        el.focus();
    }
    aichatOnSessionSearch('');
}

/**
 * 排序用的时间戳。
 *
 * 设备的 `last_active_at` 对"刚建好、还没说话"的会话是不可靠的：实测连建三个空会话，
 * 三个的时间戳完全相同，sort 只能靠运气。所以本端新建的会话额外记在
 * `aichatPinnedCid` 上，直接排到最前——否则新建完看不出"切过去了"。
 */
function aichatSessionActiveAt(s) {
    return s.last_active_at || (s.time && (s.time.updated || s.time.created)) || 0;
}

function aichatOrderSessions(list) {
    return [...list].sort((a, b) => {
        const pa = aichatSessionCid(a) === aichatPinnedCid ? 1 : 0;
        const pb = aichatSessionCid(b) === aichatPinnedCid ? 1 : 0;
        if (pa !== pb) return pb - pa;
        return aichatSessionActiveAt(b) - aichatSessionActiveAt(a);
    });
}

/**
 * 当前选中的工作区。
 * 会话列表 / 新建 / 消息 / 事件流都带上它，这样同一个人的多个工作区能分开看。
 * 没有"默认运行时"这个选项了：不传 workspace_agent_id 时后端也用预置工作区，
 * 所以下拉框里只有一个工作区时会自动选中它。
 */
const aichatReconnectDelayMs = 3000;
let aichatWorkspaceAgentId = '';
let aichatWorkspaces = [];
let aichatResidualState = null;

/** 把选中的工作区拼到 URL 上。 */
function aichatWsQuery(sep = '?') {
    return aichatWorkspaceAgentId
        ? `${sep}workspace_agent_id=${encodeURIComponent(aichatWorkspaceAgentId)}`
        : '';
}

/** 把选中的工作区拼进请求 body。 */
function aichatWsBody(obj) {
    if (!aichatWorkspaceAgentId) return obj;
    return Object.assign({ workspace_agent_id: Number(aichatWorkspaceAgentId) }, obj);
}

/** 拉取"我可选的工作区"（只含已就绪的），填进工具栏下拉。 */
async function aichatLoadWorkspaces() {
    const sel = document.getElementById('aichat-workspace');
    if (!sel) return;
    try {
        const resp = await fetch('/api/ai/sessions/workspaces');
        const data = await resp.json();
        aichatWorkspaces = Array.isArray(data.workspaces) ? data.workspaces : [];
    } catch (err) {
        aichatWorkspaces = [];
    }
    const cur = aichatWorkspaceAgentId;
    sel.innerHTML = aichatWorkspaces.map(w => {
        const tag = w.is_builtin ? '（预置）' : '';
        return `<option value="${w.workspace_agent_id}">${aichatEsc(w.name)}${tag}</option>`;
    }).join('');

    // 原选择还在列表里就保留；否则落到第一个就绪的工作区。
    // 没有"默认运行时"可选了，不选就等于用预置工作区，所以这里必须选一个。
    const stillThere = aichatWorkspaces.some(w => String(w.workspace_agent_id) === String(cur));
    if (!stillThere) {
        aichatWorkspaceAgentId = aichatWorkspaces.length
            ? String(aichatWorkspaces[0].workspace_agent_id) : '';
    }
    sel.value = aichatWorkspaceAgentId;

    const w = aichatWorkspaces.find(x => String(x.workspace_agent_id) === String(aichatWorkspaceAgentId));
    const status = document.getElementById('aichat-runtime-status');
    if (status) {
        if (w) {
            status.textContent = `${w.name} · ${w.cloud_ip}`;
            status.className = 'ai-runtime-pill is-ok';
        } else {
            // 一个就绪的工作区都没有：明确说要先初始化，别显示成"已就绪"
            status.textContent = '未初始化 · 请先在设置页初始化一个工作区';
            status.className = 'ai-runtime-pill is-warn';
        }
    }
}

/**
 * 打开「会话清理设置」弹窗。
 * 每个工作区一行，标题写明只影响当前用户，避免看成全局配置。
 */
function aichatOpenRetentionModal() {
    aichatCloseRetentionModal();
    // 用工作区接口返回的所属人，别用页面缓存的 currentUser（可能不是同一个人）
    const userName = (aichatWorkspaces[0] && aichatWorkspaces[0].employee_name) || '';
    const rows = aichatWorkspaces.map(w => `
        <tr>
            <td>
                <div class="ai-retention-ws">${aichatEsc(w.name || '-')}</div>
                <div class="ai-retention-path">${aichatEsc(w.workspace_path || '')}</div>
            </td>
            <td class="ai-retention-ip">${aichatEsc(w.cloud_ip || '-')}</td>
            <td>
                <input type="number" min="0" max="3650" step="1"
                    value="${Number(w.session_retention_days ?? 7)}"
                    data-wa-id="${w.workspace_agent_id}">
                <span class="ai-retention-unit">天</span>
            </td>
        </tr>`).join('');
    const modal = document.createElement('div');
    modal.className = 'modal on';
    modal.id = 'aichat-retention-modal';
    modal.innerHTML = `
        <div class="modal-content" style="max-width:720px">
            <div class="modal-header ai-retention-header">
                <div>
                    <div class="modal-title">会话清理设置</div>
                    <div class="ai-retention-sub">
                        ${userName ? `<span class="ai-retention-user">${aichatEsc(userName)}</span>` : ''}
                        <span>只影响你自己的执行机工作区</span>
                    </div>
                </div>
                <button class="modal-close" onclick="aichatCloseRetentionModal()">×</button>
            </div>
            <div class="modal-body">
                <section class="ai-panel">
                    <div class="ai-panel-head">
                        <div>
                            <h4 class="ai-panel-title">每个工作区的保留天数</h4>
                            <p class="ai-panel-desc">按最后一次活动时间计算；超过天数且不在运行的会话会被自动删除，0 表示该工作区不清理。</p>
                        </div>
                    </div>
                    ${aichatWorkspaces.length ? `
                    <div class="ai-retention-wrap">
                        <table class="ai-retention-table">
                            <thead><tr><th>工作区</th><th>执行机</th><th>保留天数</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>` : '<div class="ai-retention-empty">还没有已就绪的工作区，请先在设置页初始化。</div>'}
                </section>

                <section class="ai-panel">
                    <div class="ai-panel-head">
                        <div>
                            <h4 class="ai-panel-title">残留会话
                                <span class="ai-residual-status" id="aichat-residual-status" hidden></span>
                            </h4>
                            <p class="ai-panel-desc">会话文件已经不在、但执行机列表仍显示，导致删不掉的记录。检查只读；清理只释放索引，不动其他会话和文件。</p>
                        </div>
                        <button class="btn btn-secondary ai-panel-action" id="aichat-residual-check"
                            onclick="aichatCheckResidual(this)">检查</button>
                    </div>
                    <div class="ai-residual-body">
                        <div class="ai-residual-empty" id="aichat-residual-empty">还没有检查。</div>
                        <div class="ai-residual-list" id="aichat-residual-list"></div>
                    </div>
                </section>
            </div>
            <div class="modal-footer ai-modal-footer">
                <div class="ai-cleanup-status" id="aichat-cleanup-status">平台配置读取中…</div>
                <div class="ai-footer-actions">
                    <button class="btn btn-secondary" onclick="aichatCloseRetentionModal()">取消</button>
                    <button class="btn btn-primary" onclick="aichatSaveRetentionModal(this)"
                        ${aichatWorkspaces.length ? '' : 'disabled'}>保存</button>
                </div>
            </div>
        </div>`;
    document.body.appendChild(modal);
    aichatLoadCleanupStatus();
}

/** 平台级配置只读展示：总开关和频率由部署配置控制，页面不提供修改入口。 */
async function aichatLoadCleanupStatus() {
    const el = document.getElementById('aichat-cleanup-status');
    if (!el) return;
    try {
        const resp = await fetch('/api/ai/sessions/cleanup-status');
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        const c = data.data || {};
        const interval = Number(c.interval_ms) || 0;
        const freq = interval && interval % 60000 === 0
            ? `每 ${interval / 60000} 分钟一轮`
            : (interval ? `每 ${Math.round(interval / 1000)} 秒一轮` : '');
        el.title = '由部署配置控制，页面上不能修改';
        const parts = ['平台配置'];
        if (c.enabled) {
            parts.push('自动清理已开启');
            if (freq) parts.push(freq.replace('一轮', ''));
            const last = c.last_run || {};
            if (last.started_at) {
                parts.push(`上次删除 ${Number(last.deleted) || 0} 条`);
                el.title += `；上次运行：${new Date(last.started_at).toLocaleString('zh-CN')}`;
            }
        } else {
            parts.push('自动清理已关闭');
        }
        el.innerHTML = `<span class="ai-cleanup-dot ${c.enabled ? 'is-on' : 'is-off'}"></span>`
            + `<span class="ai-cleanup-text">${aichatEsc(parts.join(' · '))}</span>`
            + '<span class="ai-cleanup-lock">只读</span>';
    } catch (err) {
        el.innerHTML = '<span class="ai-cleanup-dot is-off"></span>'
            + `<span class="ai-cleanup-text">${aichatEsc(`平台配置读取失败：${err.message}`)}</span>`;
    }
}

function aichatCloseRetentionModal() {
    const modal = document.getElementById('aichat-retention-modal');
    if (modal) modal.remove();
}

/** 保存弹窗里所有工作区的保留天数；0 表示该工作区不自动清理。 */
async function aichatSaveRetentionModal(btn) {
    const inputs = Array.from(document.querySelectorAll(
        '#aichat-retention-modal input[data-wa-id]'));
    const items = [];
    for (const input of inputs) {
        const days = Number(input.value);
        if (!Number.isInteger(days) || days < 0 || days > 3650) {
            showToast('保留天数必须是 0-3650 的整数', 'error');
            input.focus();
            return;
        }
        items.push({ id: input.dataset.waId, days });
    }

    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '保存中…';
    const failures = [];
    for (const item of items) {
        try {
            const resp = await fetch('/api/ai/sessions/workspace-retention', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    workspace_agent_id: Number(item.id),
                    retention_days: item.days,
                }),
            });
            const data = await resp.json();
            if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
            const w = aichatWorkspaces.find(x =>
                String(x.workspace_agent_id) === String(item.id));
            if (w) w.session_retention_days = item.days;
        } catch (err) {
            failures.push(err.message);
        }
    }
    btn.disabled = false;
    btn.textContent = original;

    if (failures.length) {
        showToast(`保存失败：${failures[0]}`, 'error');
        return;
    }
    showToast('已保存，下一轮清理生效', 'success');
    aichatCloseRetentionModal();
}

function aichatRenderResidualList() {
    const listEl = document.getElementById('aichat-residual-list');
    if (!listEl) return;
    const items = aichatResidualState || [];
    if (!items.length) {
        listEl.innerHTML = '';
        return;
    }
    listEl.innerHTML = `<div class="ai-residual-head">
            <span>会话</span><span>执行机</span><span>创建时间</span>
        </div>` + items.map(it => {
            const when = it.created_at
                ? new Date(Number(it.created_at)).toLocaleString('zh-CN') : '-';
            const shortId = String(it.session_id || '').slice(0, 8);
            return `<div class="ai-residual-row">
                <div class="ai-residual-cell-main">
                    <div class="ai-residual-title">${aichatEsc(it.title || '未命名会话')}</div>
                    <div class="ai-residual-sub">${aichatEsc(it.workspace_name || '-')}
                        · ${aichatEsc(shortId)}</div>
                </div>
                <div class="ai-residual-cell-ip">${aichatEsc(it.cloud_ip || '-')}</div>
                <div class="ai-residual-cell-time">${aichatEsc(when)}</div>
            </div>`;
        }).join('') + `<div class="ai-residual-actions">
            <span class="ai-residual-count">共 ${items.length} 条</span>
            <button class="btn btn-primary" onclick="aichatCleanResidual(this)">
                清理这 ${items.length} 条</button></div>`;
}

/** 检查残留会话：只读，不改执行机数据。 */
async function aichatCheckResidual(btn) {
    const statusEl = document.getElementById('aichat-residual-status');
    const listEl = document.getElementById('aichat-residual-list');
    const emptyEl = document.getElementById('aichat-residual-empty');
    if (!statusEl || !listEl || !emptyEl) return;
    aichatResidualState = null;
    listEl.innerHTML = '';
    statusEl.hidden = true;
    statusEl.textContent = '';
    statusEl.className = 'ai-residual-status';
    emptyEl.hidden = false;
    emptyEl.textContent = '正在检查执行机…';
    const original = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
    try {
        const resp = await fetch('/api/ai/sessions/residual');
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        const items = (data.data && data.data.residual) || [];
        const errors = (data.data && data.data.errors) || [];
        if (items.length) {
            aichatResidualState = items;
            statusEl.hidden = false;
            statusEl.textContent = errors.length
                ? `${items.length} 条 · ${errors.length} 台失败` : `${items.length} 条`;
            statusEl.className = 'ai-residual-status is-warn';
            if (errors.length) statusEl.title = errors[0].message;
            emptyEl.hidden = true;
            aichatRenderResidualList();
        } else if (errors.length) {
            statusEl.hidden = false;
            statusEl.textContent = '部分失败';
            statusEl.className = 'ai-residual-status is-error';
            emptyEl.hidden = false;
            emptyEl.textContent = errors[0].message;
        } else {
            statusEl.hidden = false;
            statusEl.textContent = '正常';
            statusEl.className = 'ai-residual-status is-ok';
            emptyEl.hidden = false;
            emptyEl.textContent = '未发现残留会话';
        }
    } catch (err) {
        statusEl.hidden = false;
        statusEl.textContent = '检查失败';
        statusEl.className = 'ai-residual-status is-error';
        emptyEl.hidden = false;
        emptyEl.textContent = err.message;
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = original; }
    }
}

/** 清理残留：把执行机上“无会话文件”的绑定标为 released，不动其他会话。 */
async function aichatCleanResidual(btn) {
    const items = aichatResidualState || [];
    if (!items.length) return;
    if (!confirm(`将把 ${items.length} 条残留记录从会话列表移除`
        + `（执行机上的绑定标记为已释放，不会删除其他会话）。继续？`)) return;
    const original = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '清理中…'; }
    try {
        const resp = await fetch('/api/ai/sessions/residual/clean', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_ids: items.map(x => x.session_id) }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
        const released = (data.data && data.data.released) || [];
        const errors = (data.data && data.data.errors) || [];
        if (errors.length) showToast(`已清理 ${released.length} 条残留会话\n${errors.length} 台执行机失败：${errors[0].message}`, 'error');
        else showToast(`已清理 ${released.length} 条残留会话`, 'success');
        aichatResidualState = null;
        aichatRenderResidualList();
        aichatLoadSessions();
        await aichatCheckResidual(document.getElementById('aichat-residual-check'));
    } catch (err) {
        showToast(`清理失败：${err.message}`, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = original; }
    }
}

/** 切换工作区：断开旧事件流、清空当前会话、按新工作区重新拉列表。 */
async function aichatSwitchWorkspace(value) {
    aichatWorkspaceAgentId = value || '';
    aichatCloseEvents();
    aichatCurrentCid = null;
    aichatSessions = [];
    aichatSessionsDirectory = '';
    const box = document.getElementById('aichat-messages');
    if (box) box.innerHTML = '<p class="rt-placeholder">请选择一个会话</p>';
    aichatSetGenerating(false);
    // 徽标跟着选中的工作区走；"在CSC-Codex工作流web打开"的链接也要跟着换
    const w = aichatWorkspaces.find(x => String(x.workspace_agent_id) === String(aichatWorkspaceAgentId));
    const status = document.getElementById('aichat-runtime-status');
    if (status && w) {
        status.textContent = `${w.name} · ${w.cloud_ip}`;
        status.className = 'ai-runtime-pill is-ok';
    }
    await aichatLoadRuntime();
    await aichatLoadSessions();
}

/** 会话项：两行（标题 + 状态），选中态只在左栏出现一处强调色 */
function aichatRenderSessions() {
    const listEl = document.getElementById('aichat-session-list');
    if (!listEl) return;
    // 选中集合里剔除已经不在列表的会话（被删/换工作区），否则「已选 N 项」会虚高，
    // 点删除时还会带上不存在的 cid。放在空列表判断之前：删光了也要把计数归零。
    const present = new Set(aichatSessions.map(aichatSessionCid).filter(Boolean));
    for (const cid of [...aichatBatchSelected]) {
        if (!present.has(cid)) aichatBatchSelected.delete(cid);
    }
    // 父会话勾上就必须带着子会话：列表刷新后新出现的子会话也要补进选中集合，
    // 否则「已选 N 项」与实际会删掉的数量对不上。
    for (const cid of [...aichatBatchSelected]) {
        for (const c of aichatChildrenOf(cid)) {
            const ccid = aichatSessionCid(c);
            if (ccid) aichatBatchSelected.add(ccid);
        }
    }
    if (!aichatSessions.length) {
        // 空列表是有意义的：说明当前工作空间确实还没有会话，而不是加载失败
        const dir = aichatSessionsDirectory ? `<br><span class="rt-empty-dir">${aichatEsc(aichatSessionsDirectory)}</span>` : '';
        listEl.innerHTML = `<div class="rt-empty">当前工作空间暂无会话${dir}<br>点击上方「新建会话」开始</div>`;
        aichatUpdateBatchCount();
        return;
    }

    const ordered = aichatOrderSessions(aichatSessions);
    // 子会话按 parentID 挂到主会话下面；主会话自己不在当前列表里（换过工作区、
    // 已删除）时，子会话照常按顶层平铺，不能因为找不到父级就整条不显示。
    const q = (aichatSessionQuery || '').trim().toLowerCase();
    const groups = aichatFilterGroups(aichatGroupSessions(ordered), q);
    if (!groups.length) {
        listEl.innerHTML = `<div class="rt-empty">没有匹配「${aichatEsc(q)}」的会话<br>清空搜索框可恢复全部会话</div>`;
        aichatUpdateBatchCount();
        return;
    }
    listEl.innerHTML = groups.map(g => {
        const cid = aichatSessionCid(g.session);
        const hasActiveChild = g.children.some(c => aichatSessionCid(c) === aichatCurrentCid);
        // 默认收起；正在看的就是它下面的子会话时强制展开，否则选中的那条会看不见。
        // 搜索时整组展开：命中的子会话不能藏在收起的分组里（父会话命中时也展开，
        // 用户能直接看到整组上下文）。
        const expanded = aichatExpandedParents.has(cid) || hasActiveChild
            || (!!q && g.children.length > 0);
        const head = aichatSessionRowHtml(g.session, 0, g.children.length, expanded);
        if (!g.children.length) return head;
        const body = expanded ? g.children.map(c => aichatSessionRowHtml(c, 1)).join('') : '';
        return head + `<div class="rt-session-children${expanded ? '' : ' is-collapsed'}">${body}</div>`;
    }).join('');
    aichatUpdateBatchCount();
}

/** 收起/展开一个主会话下的子会话。只重绘列表，不动当前选中的会话。 */
function aichatToggleChildren(cid) {
    if (!cid) return;
    if (aichatExpandedParents.has(cid)) aichatExpandedParents.delete(cid);
    else aichatExpandedParents.add(cid);
    aichatRenderSessions();
}

/**
 * 按 parentID 把子会话挂到主会话下面。
 *
 * 只有 parentID 恰好命中列表里的某个会话 id 才算子会话——设备返回的
 * parentID 在某些历史数据里指向已不存在的会话，那种就当它没有父级。
 * 顺序沿用调用方排好的顺序，不重新排：主会话之间按活跃时间，子会话组内
 * 保持设备返回的相对次序（它们是同一轮巡检并发拉起的，时间戳全一样）。
 */
function aichatGroupSessions(ordered) {
    const byId = new Map();
    ordered.forEach(s => { const cid = aichatSessionCid(s); if (cid) byId.set(cid, s); });
    const childrenOf = new Map();
    ordered.forEach(s => {
        const parent = s.parentID || s.parent_id;
        if (parent && parent !== aichatSessionCid(s) && byId.has(parent)) {
            if (!childrenOf.has(parent)) childrenOf.set(parent, []);
            childrenOf.get(parent).push(s);
        }
    });
    return ordered
        .filter(s => {
            const parent = s.parentID || s.parent_id;
            return !(parent && parent !== aichatSessionCid(s) && byId.has(parent));
        })
        .map(s => ({ session: s, children: childrenOf.get(aichatSessionCid(s)) || [] }));
}

/**
 * 列表里的一行。depth=1 时是挂在主会话下的子会话。
 * childCount 只在主会话行上传入，用来渲染折叠按钮和「N 个子会话」。
 */
function aichatSessionRowHtml(s, depth, childCount, expanded) {
    const cid = aichatSessionCid(s);
    const hasKids = !depth && childCount > 0;
    const isExpanded = hasKids && !!expanded;
    // 事件流知道的状态优先：设备列表返回的 state 在会话 stop 过之后恒为 "stopped"，
    // 即便它正在跑。事件流没见证过这个会话时，才退回列表接口的值；见证过就以
    // 事件流为准，空闲时不显示设备那个不可靠的 "stopped"。
    const live = aichatLiveStates.get(cid);
    const state = live === 'busy' ? '运行中'
        : live === 'idle' ? ''
        : (s.state || s.status || '').toString();
    const active = cid === aichatCurrentCid ? ' is-active' : '';
    const childCls = depth ? ' is-child' : '';
    // 子会话的标题是拉起它时写进去的指令原文，很长且都以「【子 Session」开头，
    // 原样铺在列表里既撑乱又认不出是哪一项，截短并标注「子会话」。
    // 截短的只是显示文本；悬停提示用完整标题，否则长名字永远看不全。
    const fullTitle = aichatSessionTitle(s);
    const title = depth ? aichatChildLabel(s) : fullTitle;
    const tag = depth ? '<span class="rt-session-tag">子会话</span>' : '';
    // 折叠按钮：展开时朝下、收起时朝右。做成 20x20 的方块并带描边，
    // 原来那个裸三角缩在行首，既难点也看不出能点。
    const fold = hasKids
        ? `<button class="rt-session-fold${isExpanded ? '' : ' is-collapsed'}"
                title="${isExpanded ? '收起子会话' : '展开子会话'}" aria-label="${isExpanded ? '收起' : '展开'}"
                onclick="event.stopPropagation(); aichatToggleChildren(this.closest('.rt-session-item').dataset.cid)">▾</button>`
        : (depth ? '<span class="rt-session-spacer"></span>' : '');
    // 收起时补一句数量，否则看不出这一行下面还藏着东西。
    // 只写"N 个子会话"，不写"点击 ▾ 展开"：句尾那个图标会被当成可点的按钮，
    // 真正能点的是左边的折叠键。
    const kidMeta = hasKids && !isExpanded
        ? `<div class="rt-session-meta rt-session-meta-kids">${childCount} 个子会话</div>`
        : '';
    // 勾选框只在批量操作时出现。父会话被勾选时，它的子会话强制勾上并禁用，
    // 不能再单独取消——不然会删出"父留着、子没了"的破碎树。
    // 点勾选框不触发选中会话（stopPropagation），否则每勾一个就切换一次会话。
    const locked = aichatBatchMode && aichatParentSelected(s);
    const checked = aichatBatchMode && aichatBatchSelected.has(cid) ? ' checked' : '';
    const picker = aichatBatchMode
        ? `<input type="checkbox" class="rt-session-pick"${checked}${locked ? ' disabled' : ''}
                title="${locked ? '已随父会话选中' : '选择此会话'}"
                onclick="event.stopPropagation(); aichatTogglePick(this)"
                data-cid="${aichatEsc(cid)}">`
        : '';
    // 批量操作时不显示单条删除：行上两个删除入口容易点错
    const delBtn = aichatBatchMode ? '' : `<button class="rt-session-del" title="删除会话"
                onclick="event.stopPropagation(); aichatDeleteSession(this.closest('.rt-session-item').dataset.cid)">×</button>`;
    return `<div class="rt-session-item${active}${childCls}" data-cid="${aichatEsc(cid)}"
            onclick="aichatSelectSession(this.dataset.cid)">
        ${picker}${fold}
        <div class="rt-session-text">
            <div class="rt-session-title" title="${aichatEsc(fullTitle)}">${tag}${aichatEsc(title)}</div>
            ${state ? `<div class="rt-session-meta${live === 'busy' ? ' is-live' : ''}">${aichatEsc(state)}</div>` : ''}
            ${kidMeta}
        </div>
        ${delBtn}
    </div>`;
}

/**
 * 子会话在列表里显示的名字。
 * 设备给子会话的 title 是 spawn 时的整段指令（形如「【子 Session 技能发现指令】…」），
 * 直接当标题没有区分度；这里取「】」之后的一小段作名字，取不到就截断兜底。
 */
function aichatChildLabel(s) {
    const raw = aichatSessionTitle(s) || '';
    const m = raw.match(/【子 ?Session[^】]*】\s*([\s\S]*)$/);
    const text = (m && m[1] && m[1].trim()) ? m[1].trim() : raw;
    // 40 个字：侧栏加宽后两行放得下，再长的靠 title 悬停看全称
    return text.length > 40 ? text.slice(0, 40) + '…' : text;
}

/**
 * 记下事件流给出的会话状态，并就地更新列表里那一行的状态文字。
 * 不整段重绘：`session.status` 每轮会推好几次（busy/idle 各两帧），
 * 重建 DOM 会让列表闪、还会丢掉选中态的过渡效果。
 */
function aichatMarkSessionLive(cid, statusType) {
    if (!cid) return;
    // 只认当前会话：事件覆盖整个工作空间；idle 落到一个没在跑的会话上会把
    // 界面的"生成中"提前收掉，所以非当前会话只记录状态、不碰生成指示。
    if (aichatCurrentCid && cid !== aichatCurrentCid) {
        const n = statusType === 'busy' ? 'busy' : 'idle';
        if (aichatLiveStates.get(cid) !== n) {
            aichatLiveStates.set(cid, n);
            aichatRenderSessions();
        }
        return;
    }
    const next = statusType === 'busy' ? 'busy' : 'idle';
    if (aichatLiveStates.get(cid) === next) return;
    aichatLiveStates.set(cid, next);
    const item = document.querySelector(`.rt-session-item[data-cid="${cid}"]`);
    if (!item) {
        aichatRenderSessions();
        return;
    }
    const meta = item.querySelector('.rt-session-meta');
    if (meta) {
        // 空闲就整行拿掉：设备列表的 "stopped" 是过期的，不如不显示
        meta.textContent = next === 'busy' ? '运行中' : '';
        meta.classList.toggle('is-live', next === 'busy');
        if (next !== 'busy') meta.remove();
    } else if (next === 'busy') {
        aichatRenderSessions();
    }
}

/**
 * 进入/退出批量操作。勾选框只在这个状态下渲染。
 *
 * 进出都清空选中集合：否则下次进来会莫名其妙带着上次的勾选。
 */
function aichatToggleBatchMode(on) {
    aichatBatchMode = typeof on === 'boolean' ? on : !aichatBatchMode;
    aichatBatchSelected.clear();
    const btn = document.getElementById('aichat-batch-toggle');
    const bar = document.getElementById('aichat-batch-bar');
    if (btn) {
        btn.classList.toggle('is-on', aichatBatchMode);
        btn.textContent = aichatBatchMode ? '退出批量' : '批量操作';
    }
    if (bar) bar.hidden = !aichatBatchMode;
    aichatRenderSessions();
    aichatUpdateBatchCount();
}

/** 一行的父会话 cid。设备只在子会话上写 parentID，自己指向自己的脏数据不算。 */
function aichatParentIdOf(s) {
    const p = s && (s.parentID || s.parent_id);
    return p && p !== aichatSessionCid(s) ? p : '';
}

/** 父会话是否已被勾选：此时子会话的勾选跟随父会话，不能单独改。 */
function aichatParentSelected(s) {
    const p = aichatParentIdOf(s);
    return !!(p && aichatBatchSelected.has(p));
}

/** 某主会话在当前列表里的直接子会话。 */
function aichatChildrenOf(cid) {
    return aichatSessions.filter(s => aichatParentIdOf(s) === cid);
}

/**
 * 勾/取消勾单条。
 *
 * 勾父会话 → 它下面的子会话一起勾上；取消父会话 → 一起放开。
 * 子会话在父会话被勾选期间是锁定态（复选框 disabled），这里再拦一道，
 * 避免程序化触发绕过 disabled 把子会话单独取消。
 */
function aichatTogglePick(el) {
    const cid = el && el.dataset ? el.dataset.cid : '';
    if (!cid) return;
    const s = aichatSessions.find(x => aichatSessionCid(x) === cid);
    if (s && aichatParentSelected(s)) {
        el.checked = true;
        return;
    }
    // 勾上父会话只需记它自己：aichatRenderSessions 里统一补上它的子会话，
    // "父选中 → 子选中" 这条规则只在一处实现。取消则必须显式放开子会话，
    // 因为渲染时的补齐只会加不会减。
    if (el.checked) {
        aichatBatchSelected.add(cid);
    } else {
        aichatBatchSelected.delete(cid);
        aichatChildrenOf(cid).forEach(c => {
            const ccid = aichatSessionCid(c);
            if (ccid) aichatBatchSelected.delete(ccid);
        });
    }
    // 子会话的勾选态和禁用态要跟着父会话变，所以这里必须重绘
    aichatRenderSessions();
}

/**
 * 全选/全不选。
 *
 * 按数据（aichatSessions）而不是按 DOM 里的勾选框来选：主会话默认是收起的，
 * 它下面的子会话根本没渲染出来，按 DOM 选会漏掉它们。勾父会话本来就意味着
 * 连带删除子会话，所以这里覆盖整份列表最符合预期。
 */
function aichatToggleSelectAll(on) {
    aichatBatchSelected.clear();
    if (on) {
        // "全选当前列表"：搜索时只选命中的会话，别把被过滤掉的也勾上
        for (const s of aichatFilteredSessions()) {
            const cid = aichatSessionCid(s);
            if (cid) aichatBatchSelected.add(cid);
        }
    }
    aichatRenderSessions();
}

function aichatUpdateBatchCount() {
    const n = aichatBatchSelected.size;
    const label = document.getElementById('aichat-batch-count');
    if (label) label.textContent = `已选 ${n} 项`;
    const exec = document.querySelector('.rt-batch-exec');
    if (exec) exec.disabled = n === 0;
    const all = document.getElementById('aichat-batch-all');
    if (all) {
        // 分母用当前列表（含收起的子会话，搜索时只有命中的），和"全选"的语义一致
        const total = aichatFilteredSessions().filter(s => aichatSessionCid(s)).length;
        all.checked = total > 0 && n >= total;
        all.indeterminate = n > 0 && n < total;
    }
}

/**
 * 执行批量删除。
 *
 * 父会话 → 连带删除所有层级子会话；子会话 → 只删自己，不影响父会话。
 * 这个展开在后端做（POST /api/ai/sessions/batch-delete），前端只发勾选的 cid，
 * 这样即便前端列表截图不是最新，也以后端实时读到的父子关系为准。
 */
// 批量删除失败时把每个会话的原因摆出来，不能只报"失败 N 个"
function aichatShowDeleteFailures(failed) {
    const rows = (failed || []).map(f => {
        const s = aichatSessions.find(x => aichatSessionCid(x) === f.cid);
        const title = s ? aichatSessionTitle(s) : f.cid;
        return `· ${title}\n  ${f.error || '未知原因'}`;
    });
    const shown = rows.slice(0, 10);
    if (rows.length > shown.length) shown.push(`…另有 ${rows.length - shown.length} 个`);
    alert(`以下 ${rows.length} 个会话删除失败：\n\n${shown.join('\n\n')}`);
}

async function aichatBatchDelete() {
    const cids = [...aichatBatchSelected];
    if (cids.length === 0) { showToast('请先选择要删除的会话', 'error'); return; }

    // 提示里说清楚：选了父会话会连带删掉它下面的子会话
    const selectedParents = [];
    for (const cid of cids) {
        const s = aichatSessions.find(x => aichatSessionCid(x) === cid);
        const isChild = !!(s && (s.parentID || s.parent_id));
        if (!isChild) selectedParents.push(cid);
    }
    const hint = selectedParents.length
        ? `\n\n其中 ${selectedParents.length} 个是主会话，它们下面的子会话会一并删除。`
        : '';
    if (!confirm(`确定删除选中的 ${cids.length} 个会话？${hint}\n\n此操作不可恢复。`)) return;

    const exec = document.querySelector('.rt-batch-exec');
    if (exec) { exec.disabled = true; exec.textContent = '删除中…'; }
    try {
        const resp = await fetch('/api/ai/sessions/batch-delete' + aichatWsQuery(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cids }),
        });
        const out = await resp.json();
        if (!resp.ok) {
            showToast(out.error || '批量删除失败', 'error');
            return;
        }
        const okN = (out.deleted || []).length;
        const badN = (out.failed || []).length;
        if (badN === 0) {
            showToast(`已删除 ${okN} 个会话`, 'success');
        } else {
            showToast(`${okN} 个删除成功，${badN} 个失败`, 'error');
            aichatShowDeleteFailures(out.failed);
        }
        // 当前打开的会话被删掉了就清空右侧，和单条删除保持一致
        if (aichatCurrentCid && (out.deleted || []).includes(aichatCurrentCid)) {
            aichatCurrentCid = null;
            const box = document.getElementById('aichat-messages');
            if (box) box.innerHTML = '<p class="rt-placeholder">请选择一个会话</p>';
            // 分页状态跟着当前会话走：不清掉，已删会话的历史缓存会残留
            aichatLoadedMessages = [];
            aichatHasMoreHistory = false;
            aichatLoadingHistory = false;
        }
        aichatBatchSelected.clear();
        await aichatLoadSessions();
    } catch (e) {
        showToast('批量删除失败: ' + e.message, 'error');
    } finally {
        // 按钮的可用性只由"选中数量"决定；直接置回可点会在选中被清空后
        // 留下一个能点但没东西可删的按钮
        if (exec) exec.textContent = '删除所选';
        aichatUpdateBatchCount();
    }
}

/**
 * 删会话。设备与工作流 web 读的是同一份数据，所以这里删掉就等于在 web 上也删掉，
 * 必须把这一点明确写进确认框，不能只说"删除会话"。
 */
async function aichatDeleteSession(cid) {
    const s = aichatSessions.find(x => aichatSessionCid(x) === cid);
    const title = s ? aichatSessionTitle(s) : cid;
    const ok = confirm(
        `确定删除会话「${title}」吗？\n\n`
        + '注意：这会同时删除 CSC-Codex 工作流 web 上的该会话，且无法恢复。'
    );
    if (!ok) return;
    try {
        const resp = await fetch(`/api/ai/sessions/${encodeURIComponent(cid)}`, { method: 'DELETE' });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
            alert('删除失败: ' + (data.error || resp.status));
            // 409/5xx 都说明会话可能仍然存在：重拉列表，别让页面停在"已删除"的假象上；
            // 5xx 还可能触发过自动恢复，让顶部进度条出现。
            if (resp.status === 409 || resp.status >= 500) {
                aichatCheckCodexHealth();
                aichatLoadSessions();
            }
            return;
        }
        if (aichatCurrentCid === cid) {
            aichatCurrentCid = null;
            const box = document.getElementById('aichat-messages');
            if (box) box.innerHTML = '<p class="rt-placeholder">请选择一个会话</p>';
        }
        await aichatLoadSessions();
    } catch (err) {
        alert('删除异常: ' + err.message);
    }
}

function aichatSelectSession(cid) {
    if (window.PlatformProduct?.current()) aichatCloseEvents();
    aichatCurrentCid = cid;
    aichatRenderSessions();
    // 换会话一律从头看最新，把跟随状态重置，避免上一个会话"翻过历史"污染这一个
    const box = document.getElementById('aichat-messages');
    if (box) {
        aichatBindScroll(box);
        box._aichatFollowBottom = true;
        // 先给反馈：切过去如果请求慢或失败，用户至少知道点到了，而不是
        // 停在上一会话的内容上以为卡死
        box.innerHTML = '<p class="rt-placeholder">正在加载会话…</p>';
    }
    aichatLoadMessages();
    aichatConnectEvents();
}

// ==================== 生成事件流 ====================

/**
 * 订阅设备生成事件（SSE 透传）。
 *
 * 一条 /events 连接覆盖该工作空间下所有会话，事件里带 sessionID，
 * 前端只处理当前会话的，换会话不必重连。
 *
 * 重连分两种：
 *   - EventSource 自己会重连（网络抖动、服务重启），readyState=CONNECTING；
 *   - 但后端返回错误（例如会话被 stop 后运行时失效返回 412）时会进入 CLOSED，
 *     **浏览器不会自动重连**。此时必须把引用置空并自己重建，否则
 *     `if (aichatEventSource) return` 会一直拦住，页面永远停在"未连接"、
 *     AI 一直"思考中"（因为没有任何事件来把状态收尾）。
 */
function aichatConnectEvents() {
    if (typeof EventSource === 'undefined') return;
    // 页面已销毁（含离开页面后迟到的异步调用）：不再重建长连接
    if (aichatDestroyed) return;
    if (aichatEventSource && aichatEventSource.readyState !== EventSource.CLOSED) return;
    // 马上要建新连接，旧的待重连定时器作废，避免切会话后用旧上下文重连
    if (aichatReconnectTimer) {
        clearTimeout(aichatReconnectTimer);
        aichatReconnectTimer = null;
    }
    // 上一把已经彻底关闭了，先丢掉引用再建新的
    if (aichatEventSource) aichatEventSource = null;

    const query = new URLSearchParams(aichatWsQuery());
    const product = window.PlatformProduct?.current();
    if (product) {
        if (!aichatCurrentCid) return;
        query.set('session_id', aichatCurrentCid);
        query.set('platform_product', product);
    }
    const es = new EventSource('/api/ai/sessions/events?' + query);
    aichatEventSource = es;
    es.onopen = () => aichatSetStreamState('live');
    es.onerror = () => {
        // CONNECTING 说明浏览器自己在退避重连，等它即可
        if (es.readyState === EventSource.CLOSED) {
            aichatSetStreamState('retry');
            if (aichatEventSource === es) aichatEventSource = null;
            // 稍后重建；页面销毁/会话已清空时回调直接放弃
            if (aichatReconnectTimer) clearTimeout(aichatReconnectTimer);
            aichatReconnectTimer = setTimeout(() => {
                aichatReconnectTimer = null;
                if (aichatDestroyed || !aichatCurrentCid) return;
                aichatConnectEvents();
            }, aichatReconnectDelayMs);
        } else {
            aichatSetStreamState('retry');
        }
    };
    es.onmessage = (e) => {
        let evt;
        try { evt = JSON.parse(e.data); } catch (_) { return; }
        aichatHandleEvent(evt);
    };
}

function aichatCloseEvents() {
    // 待执行的重连定时器必须一起取消，否则关掉连接 3 秒后又被建回来
    if (aichatReconnectTimer) {
        clearTimeout(aichatReconnectTimer);
        aichatReconnectTimer = null;
    }
    if (aichatEventSource) {
        aichatEventSource.close();
        aichatEventSource = null;
    }
    aichatSetStreamState('off');
}

/** 顶部状态徽标：真实连接状态，不是猜的 */
function aichatSetStreamState(kind) {
    const el = document.getElementById('aichat-stream-status');
    if (!el) return;
    const text = { live: '实时', retry: '重连中', off: '未连接' }[kind] || '';
    el.className = `rt-stream-pill is-${kind}`;
    el.textContent = text;
    el.hidden = kind === 'off';
}

function aichatHandleEvent(evt) {
    const p = (evt && evt.properties) || {};
    // 事件覆盖整个工作空间，只认当前会话
    if (p.sessionID && aichatCurrentCid && p.sessionID !== aichatCurrentCid) return;

    switch (evt.type) {
        case 'message.updated':
            if (p.info && p.info.role === 'assistant') {
                // 新消息开始；assistant 的气泡先建出来，后续 part 往里灌
                aichatEnsureMsgEl(document.getElementById('aichat-messages'), p.info.id);
                // completed 时刻必须回读一次：实测设备的 part.updated 有时只推一个空 text
                // （长回复尤其明显），全文只存在于 /messages。不补这一步，气泡会永远是空的。
                if (p.info.time && p.info.time.completed) {
                    aichatReloadLatest().then(() => aichatSetGenerating(false));
                    // 设备会在首条消息发出后 1~2 秒内把 "New session - <时间>" 换成
                    // 由消息内容生成的标题，列表不重拉就会一直是旧标题。
                    aichatRefreshSessionTitles();
                }
            }
            break;
        case 'message.part.updated':
            aichatApplyPart(p.part);
            break;
        case 'message.part.delta':
            // 设备真正的逐字增量：properties.delta 是本帧新增的文字，需要累加
            aichatAppendDelta(p);
            break;
        case 'session.status':
            // 列表里的 state/status 是设备在会话创建时写死的（stop 过就是 "stopped"，
            // 重新发消息也不会改），所以列表上的状态只能由这里的事件流实时盖掉，
            // 否则会话明明在跑、列表还显示 stopped。
            aichatMarkSessionLive(p.sessionID, p.status && p.status.type);
            if (p.status && p.status.type === 'idle') {
                // 兜底：即便没收到 completed 的 message.updated，idle 也意味着本轮结束
                aichatSetGenerating(false);
                aichatReloadLatest();
            } else {
                aichatSetGenerating(true);
            }
            break;
        default:
            // server.connected / server.heartbeat 等无需处理
            break;
    }
}

/**
 * part.text 是当前累计全文，直接覆盖而不是拼接，天然幂等。
 * 注意：设备在这条事件里推的常常是空串（正文走 message.part.delta），
 * 所以不能把"空"当成"清空"——只有非空才覆盖。
 */
function aichatApplyPart(part) {
    if (!part) return;
    // 工具调用：设备会推 running → completed 两帧，同一个 id，原地更新
    if (part.type === 'tool') { aichatApplyToolPart(part); return; }
    if (part.type && part.type !== 'text') return;
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    const el = aichatEnsureMsgEl(box, part.messageID);
    if (!el) return;
    el.classList.add('is-pending');
    if (part.text) {
        el.querySelector('.rt-msg-body').textContent = part.text;
        aichatScrollIfNearBottom(box);
    }
}

/**
 * 工具调用的渲染卡片。
 *
 * 设备推的是 `message.part.updated`，`part.type === 'tool'`，同一 `id` 会来两帧：
 *   { state: { input, status:'running', time:{start}, title } }
 *   { state: { input, output, status:'completed', time:{start,end} } }
 * `tool` 是工具名（实测 `bash`），`state.title` 也是它。
 * 以前这里只认 text，tool 帧被直接 return 掉，所以平台上看不到 AI 在干什么。
 *
 * 输入/输出的展示：参数原样 JSON、输出纯文本，都折叠在卡片里，默认展开命令、
 * 收起输出——输出可能很长，默认摊开会把对话刷没。
 */
/**
 * 取（或建）当前消息里的工具调用分组容器。
 *
 * 同一条助手消息内所有工具卡片都放进来，插在正文之前——正文容器会被
 * markdown 整体覆盖，放在里面会被冲掉。
 */
function aichatToolGroup(msgEl) {
    let group = msgEl.querySelector('.rt-tools');
    if (group) return group;
    group = document.createElement('div');
    group.className = 'rt-tools';
    group.innerHTML = '<button class="rt-tools-head" type="button"></button>'
        + '<div class="rt-tools-body"></div>';
    const head = group.querySelector('.rt-tools-head');
    head.addEventListener('click', ev => {
        ev.stopPropagation();
        group.classList.toggle('is-open');
        aichatRefreshToolGroup(group);
    });
    const bodyEl = msgEl.querySelector('.rt-msg-body');
    msgEl.insertBefore(group, bodyEl || null);
    return group;
}

/** 更新分组的标题与折叠状态：折叠时最多露两行 */
function aichatRefreshToolGroup(group) {
    if (!group) return;
    // 传进来的可能是 .rt-tools-body（card.parentElement），统一上溯到分组
    if (!group.classList.contains('rt-tools')) group = group.closest('.rt-tools');
    if (!group || !group.isConnected) return;
    const cards = group.querySelectorAll('.rt-tool');
    const n = cards.length;
    if (!n) { group.remove(); return; }
    const running = [...cards].filter(c => c.dataset.phase !== 'done' && c.dataset.phase !== 'error').length;
    const failed = [...cards].filter(c => c.dataset.phase === 'error').length;
    const open = group.classList.contains('is-open');
    // 3 条以上才折叠：2 条以内本来就不占地方，没必要让用户多点一次。
    // 多出来的默认收起，只露前两行——正是它占屏的原因。
    const wasFoldable = group.classList.contains('is-foldable');
    group.classList.toggle('is-foldable', n > 2);
    if (n <= 2) group.classList.add('is-open');
    // 刚变成可折叠（2 → 3 条）时收起一次；之后用户手动展开的状态保留
    else if (!wasFoldable) group.classList.remove('is-open');

    const head = group.querySelector('.rt-tools-head');
    if (!head) return;
    let text = `${n} 次工具调用`;
    if (running) text += ` · ${running} 个进行中`;
    else if (failed) text += ` · ${failed} 个失败`;
    // 全部完成时显示整批耗时的极值。不能相加：设备对并行发起的整批命令
    // 给的是同一段起止时间，相加等于把同一段时间重复累加 17 次。
    // 极值也说明了实际情况——这一批就是跑得最久那条的时长。
    else {
        const ms = [...cards].map(c => Number(c.dataset.dur) || 0).filter(v => v > 0);
        if (ms.length) {
            const lo = Math.min(...ms), hi = Math.max(...ms);
            // 并行批次的起止时间本来就完全一致，此时区间没有信息量，只写一个值
            text += ` · ${lo === hi ? aichatFmtDur(hi) : `${aichatFmtDur(lo)}~${aichatFmtDur(hi)}`}`;
        }
    }
    text += open ? ' ▴' : ' ▾';
    if (head.textContent !== text) head.textContent = text;
    head.hidden = n <= 2;
}

/** 毫秒 → "1.2s" / "75s"；不足 1 秒按 1 位小数，超过 10 秒省掉小数 */
function aichatFmtDur(ms) {
    const s = ms / 1000;
    return s >= 10 ? `${Math.round(s)}s` : `${s.toFixed(1)}s`;
}

function aichatApplyToolPart(part) {
    const box = document.getElementById('aichat-messages');
    if (!box || !part.id) return;
    const el = aichatEnsureMsgEl(box, part.messageID);
    if (!el) return;
    el.classList.add('is-pending');

    let card = el.querySelector(`.rt-tool[data-call="${CSS.escape(part.id)}"]`);
    if (!card) {
        card = document.createElement('div');
        card.className = 'rt-tool';
        card.dataset.call = part.id;
        // 同一轮里的工具调用放进一个分组容器：一次任务可能有几十条命令，
        // 逐条排下来会吃掉整屏，所以整组可折叠、折叠时最多露两行。
        const group = aichatToolGroup(el);
        group.querySelector('.rt-tools-body').appendChild(card);
        aichatRefreshToolGroup(group);
    }
    const st = part.state || {};
    const done = st.status === 'completed' || st.status === 'error' || st.status === 'failed';
    const name = part.tool || st.title || 'tool';
    // 设备的三段状态（实测帧序）：running 且无 output → 等待；
    // running 且有 output → 正在输出；completed → 完成。
    const hasOut = st.output !== undefined && st.output !== null;
    const phase = done ? (st.status === 'completed' ? 'done' : 'error')
        : (hasOut ? 'streaming' : 'waiting');
    card.dataset.phase = phase;

    card.classList.toggle('is-done', done);
    card.classList.toggle('is-error', st.status === 'error' || st.status === 'failed');
    // 整块重建 innerHTML，事件委托挂在卡片上（只挂一次）
    if (!card.dataset.bound) {
        card.dataset.bound = '1';
        card.addEventListener('click', ev => {
            const b = ev.target.closest('.rt-tool-toggle');
            if (!b) return;
            // 命令全文与输出都是浮层，同一时刻只开一个，避免互相遮挡
            aichatCloseToolOutputs(card);
            if (b.dataset.cmd === '1') {
                const full = card.querySelector('.rt-tool-cmd-full');
                if (!full) return;
                full.hidden = !full.hidden;
                b.textContent = full.hidden ? '展开' : '收起';
                if (!full.hidden) aichatCloseCmdFull(card);
                ev.stopPropagation();
                return;
            }
            const out = card.querySelector('.rt-tool-out');
            if (!out) return;
            out.hidden = !out.hidden;
            b.textContent = out.hidden ? '输出' : '收起';
            ev.stopPropagation();
        });
        // 点空白处收起浮层（只注册一次）
        if (!window.__rtToolOutsideBound) {
            window.__rtToolOutsideBound = true;
            const closeAll = () => { aichatCloseToolOutputs(null); aichatCloseCmdFull(null); };
            document.addEventListener('click', ev => {
                if (ev.target.closest('.rt-tool-toggle, .rt-tool-out, .rt-tool-cmd-full')) return;
                closeAll();
            });
            // 滚动时卡片会移动而浮层不会，直接收起
            const box = document.getElementById('aichat-messages');
            if (box) box.addEventListener('scroll', closeAll, { passive: true });
        }
    }

    // 命令/参数：优先用一眼能看懂的一条（bash 的 command），否则整段 JSON
    const input = st.input || {};
    const headline = input.command || input.path || input.query || input.url || '';
    const inputText = headline || (Object.keys(input).length ? JSON.stringify(input, null, 2) : '');
    // time.end 有时比 status=completed 晚一帧才到，先别显示 0.0s
    const t = st.time || {};
    const durMs = (t.start && t.end && t.end >= t.start) ? (t.end - t.start) : 0;

    // 单行：点 名称 命令 状态 [输出]
    // 命令超长由 CSS 省略；没有可读命令时把整段 JSON 塞进 tooltip，不占额外行。
    // 只要有输出就允许看（输出过程中也能展开），不必等完成
    const hasOutput = hasOut && String(st.output).trim() !== '';
    const prevOut = card.querySelector('.rt-tool-out');
    // 完成后一律收起：一次任务十几条命令，全开着会把对话刷没。
    // 用户想看得自己点，且这个"自动收起"只在 running→done 的那一帧发生一次，
    // 之后在同一张已完成的卡片上手动展开不会被抢回去。
    const wasDone = card.dataset.settled === '1';
    const outOpen = done ? (wasDone && prevOut ? !prevOut.hidden : false)
        : (prevOut ? !prevOut.hidden : false);
    if (done) card.dataset.settled = '1';

    // 多行命令：有换行、或单行很长放不下时，给「展开」看全文。
    // 单行能放下就不给按钮，保持一行一条不啰嗦。
    const prevCmd = card.querySelector('.rt-tool-cmd-full');
    const cmdOpen = prevCmd ? !prevCmd.hidden : false;
    const isMulti = /\n/.test(headline || inputText) || (headline || '').length > 90;

    // 状态文案：等待 → 正在输出（带已收到的字符数）→ 完成（带耗时）
    // 耗时**不在卡片上显示**：设备对同一轮里并行发起的整批命令只记一个
    // 起止时间（实测 17 条 find 同为 start=…958000 end=…033000），逐条显示
    // 会让每条都挂着一模一样的 75.0s，看着像同一条重复了 17 次。
    // 整批耗时统一由分组标题显示。
    let stateText;
    if (phase === 'done') stateText = '完成';
    else if (phase === 'error') stateText = '失败';
    else if (phase === 'streaming') stateText = `输出中 ${String(st.output).length} 字`;
    else stateText = '等待输出';
    card.dataset.dur = durMs;

    card.innerHTML =
        `<span class="rt-tool-dot"></span>`
        + `<span class="rt-tool-name">${aichatEsc(name)}</span>`
        + `<span class="rt-tool-cmd${headline ? '' : ' is-empty'}" title="${aichatEsc(inputText || '')}">`
        + `${aichatEsc(headline || (inputText ? '{…}' : ''))}</span>`
        // 多行命令：单行放不下时给一个展开按钮，展开后在卡片下方原样显示（保留换行）
        + (isMulti
            ? `<button class="rt-tool-toggle" type="button" data-cmd="1">${cmdOpen ? '收起' : '展开'}</button>`
              + `<pre class="rt-tool-cmd-full"${cmdOpen ? '' : ' hidden'}>${aichatEsc(inputText)}</pre>`
            : '')
        + `<span class="rt-tool-state is-${phase}">${stateText}</span>`
        + (hasOutput
            ? `<button class="rt-tool-toggle" type="button" data-out="1">${outOpen ? '收起' : '输出'}</button>`
              + `<div class="rt-tool-out"${outOpen ? '' : ' hidden'}>${aichatEsc(String(st.output))}</div>`
            : '');
    // 展开着输出时内容在长，浮层要跟着刷新（innerHTML 重建已覆盖文本）
    if (outOpen && prevOut) {
        const now = card.querySelector('.rt-tool-out');
        if (now) now.scrollTop = prevOut.scrollTop;
    }
    aichatRefreshToolGroup(card.parentElement);
    aichatScrollIfNearBottom(box);
}

/** 关掉除 `except` 之外已展开的工具输出（它们是浮层，叠着会互相遮） */
function aichatCloseToolOutputs(except) {
    document.querySelectorAll('.rt-tool .rt-tool-out:not([hidden])').forEach(out => {
        const card = out.closest('.rt-tool');
        if (card === except) return;
        out.hidden = true;
        const b = card && card.querySelector('.rt-tool-toggle[data-out]');
        if (b) b.textContent = '输出';
    });
}

/** 关掉除 `except` 之外已展开的命令全文 */
function aichatCloseCmdFull(except) {
    document.querySelectorAll('.rt-tool .rt-tool-cmd-full:not([hidden])').forEach(pre => {
        const card = pre.closest('.rt-tool');
        if (card === except) return;
        pre.hidden = true;
        const b = card && card.querySelector('.rt-tool-toggle[data-cmd]');
        if (b) b.textContent = '展开';
    });
}

/** HTML 转义：工具名/命令/输出都来自设备，不能直接塞进 innerHTML */
function aichatEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * 逐字增量：设备每帧只带一小段新增文字，先入缓冲，由 rAF 匀速吐出。
 *
 * 实测设备推送并不均匀：约 10 帧/秒，帧间隔中位数 77ms、最长 300ms+，
 * 每帧平均 26 字、最多 125 字。直接 `textContent = ...` 就会一块一块地蹦，
 * 看起来卡顿。改为把字符放进 backlog，用 requestAnimationFrame 每帧吐固定量，
 * 视觉上就是匀速滚动，且不会因为网络抖动而忽快忽慢。
 */
const AICHAT_CHARS_PER_FRAME = 2;   // 60fps 下约 120 字/秒
const AICHAT_CATCHUP_RATIO = 0.08;  // 积压过多时略微加快，但不允许一帧跳一大段
const AICHAT_MAX_STEP = 16;         // 单帧上限：超过这个量肉眼就能看出"蹦"

function aichatAppendDelta(p) {
    if (!p || (p.field && p.field !== 'text')) return;
    const delta = p.delta || '';
    if (!delta) return;
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    const el = aichatEnsureMsgEl(box, p.messageID);
    if (!el) return;
    el.classList.add('is-pending');
    // 完整文本始终同步记在节点上（回读对账要用），屏幕上显示的是它的前缀
    el._aichatText = (el._aichatText || '') + delta;
    aichatStartTypewriter();
    // 首个 token 到达 → 从"思考中"切到"正在输出"
    aichatMarkAnswerPhase('streaming');
}

/**
 * 助手回答的三段状态，显示在 AI 气泡头部：
 *   thinking  思考中（尚无任何 token）
 *   streaming 正在输出（光标 + 已输出字数）
 *   done      完成（去掉光标）
 *
 * 原来只有"思考中"占位，首个 token 到达就删掉，此后再没有任何进行中的提示——
 * 回答卡住时看起来和已结束一样。`session.status` 只给 busy/idle，
 * 分辨不了"在思考"和"在生成"，所以按 token 到达情况判断。
 */
function aichatMarkAnswerPhase(phase) {
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    const el = [...box.querySelectorAll('.rt-msg.is-assistant')].pop();
    if (!el) return;
    el.dataset.phase = phase;
    const head = el.querySelector('.rt-msg-head');
    if (!head) return;
    let tag = head.querySelector('.rt-msg-phase');
    // 完成后保留标记、文字改为「回答完毕」：用户需要明确知道这一轮结束了，
    // 而不是只能靠"文字不再增加"去猜。
    if (phase === 'done') {
        if (!tag) {
            tag = document.createElement('span');
            tag.className = 'rt-msg-phase';
            head.appendChild(tag);
        }
        if (tag.textContent !== '回答完毕') tag.textContent = '回答完毕';
        el.classList.remove('is-pending');
        return;
    }
    if (!tag) {
        tag = document.createElement('span');
        tag.className = 'rt-msg-phase';
        head.appendChild(tag);
    }
    // 每个 delta 都会调到这里；字数没变就不碰 DOM
    const n = (el._aichatText || '').length;
    const text = phase === 'thinking' ? '思考中' : `输出中 ${n} 字`;
    if (tag.textContent !== text) tag.textContent = text;
}

/** 回答收尾：标记改为「回答完毕」（保留，让用户知道这轮结束了） */
function aichatFinishAnswer() {
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    box.querySelectorAll('.rt-msg.is-assistant').forEach(el => {
        el.dataset.phase = 'done';
        let tag = el.querySelector('.rt-msg-phase');
        if (!tag) {
            const head = el.querySelector('.rt-msg-head');
            if (!head) return;
            tag = document.createElement('span');
            tag.className = 'rt-msg-phase';
            head.appendChild(tag);
        }
        if (tag.textContent !== '回答完毕') tag.textContent = '回答完毕';
    });
}

/** 两段文本的公共前缀长度（用于判断能否接着往后吐，而不是整段替换） */
function aichatCommonPrefix(a, b) {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    return i;
}

/** 一条 rAF 循环驱动所有气泡，避免每个 delta 都排一次回调 */
function aichatStartTypewriter() {
    if (aichatTypeRaf) return;
    const tick = () => {
        aichatTypeRaf = null;
        const box = document.getElementById('aichat-messages');
        if (!box) return;
        let pending = false;
        let grew = false;
        box.querySelectorAll('.rt-msg.is-assistant').forEach(el => {
            // 已经渲染成 markdown HTML 的气泡不再参与逐字（textContent 已不是原文）
            if (el._aichatRendered && el._aichatRendered === el._aichatText) return;
            const target = el._aichatText || '';
            const body = el.querySelector('.rt-msg-body');
            const shown = body.textContent || '';
            if (shown.length >= target.length) return;
            if (!target.startsWith(shown)) {
                // 服务端快照与屏幕内容有出入时，只要前半段一致就当作"补差额"，
                // 仍然逐字吐出，避免收尾阶段突然跳一大段。
                const common = aichatCommonPrefix(shown, target);
                if (common > 0) {
                    body.textContent = target.slice(0, common);
                    pending = true;
                } else {
                    // 完全不同的内容（重生成/换会话残留），直接落定
                    body.textContent = target;
                }
                grew = true;
                return;
            }
            pending = true;
            const backlog = target.length - shown.length;
            const step = Math.min(AICHAT_MAX_STEP,
                Math.max(AICHAT_CHARS_PER_FRAME, Math.ceil(backlog * AICHAT_CATCHUP_RATIO)));
            body.textContent = shown + target.slice(shown.length, shown.length + step);
            grew = true;
        });
        // 没有变化就不读 scrollHeight（读写混排会强制同步布局）
        if (grew) aichatScrollIfNearBottom(box);
        if (pending) aichatTypeRaf = requestAnimationFrame(tick);
    };
    aichatTypeRaf = requestAnimationFrame(tick);
}

/** 生成中：禁用发送按钮，并让最后一条助手气泡显示光标 */
function aichatSetGenerating(on) {
    const btn = document.getElementById('aichat-send-btn');
    if (btn) btn.disabled = !!on;
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    box.classList.toggle('is-generating', !!on);
    if (!on) {
        aichatHideThinking();
        aichatFinishAnswer();
        box.querySelectorAll('.rt-msg.is-pending').forEach(el => el.classList.remove('is-pending'));
        // 生成结束才做 markdown 渲染：中途渲染会把 `**粗` 这种未闭合语法画得乱七八糟，
        // 而且每帧重新解析一遍整篇也很费。
        aichatFlushMarkdown(box);
    }
}

/** 等待首个 token 期间的"思考中"占位气泡 */
function aichatShowThinking() {
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    aichatHideThinking();
    const el = document.createElement('div');
    el.className = 'rt-msg is-assistant rt-thinking';
    el.id = 'aichat-thinking';
    el.dataset.phase = 'thinking';
    el.innerHTML = '<div class="rt-msg-head">AI'
        + '<span class="rt-msg-phase">思考中</span></div>'
        + '<div class="rt-msg-body"><span class="rt-dots"><i></i><i></i><i></i></span><span class="rt-thinking-text">思考中</span></div>';
    box.appendChild(el);
    aichatScrollIfNearBottom(box);
}

function aichatHideThinking() {
    const el = document.getElementById('aichat-thinking');
    if (el) el.remove();
}

/** 把已经落定的助手气泡从纯文本升级为 markdown 渲染 */
function aichatFlushMarkdown(box) {
    box.querySelectorAll('.rt-msg.is-assistant').forEach(el => {
        const text = el._aichatText;
        if (text && el._aichatRendered !== text) aichatPaintBody(el, text);
    });
}

/**
 * 渲染一个气泡的正文。
 * 生成过程中只写纯文本（逐字动画需要按字符切片）；落定后写 markdown HTML。
 * `_aichatRendered` 记住已渲染的全文，避免重复渲染。
 */
function aichatPaintBody(el, text) {
    if (!el || !el.querySelector) return;
    const body = el.querySelector('.rt-msg-body');
    if (!body) return;
    if (el.classList.contains('is-user')) {
        body.textContent = text;
        el._aichatRendered = text;
        return;
    }
    body.innerHTML = aichatRenderMarkdown(text);
    el._aichatRendered = text;
    body.classList.toggle('is-md', true);
    aichatHighlightCode(body);
    aichatRenderMermaid(body);
}

// ==================== 代码高亮 ====================
//
// 与 mermaid 同样的策略：164KB 的库只在页面真有代码块时才加载。
// 未标注语言的块交给 highlightAuto 猜；猜不准就保持原样，不会有副作用。
let aichatHljsPromise = null;

function aichatLoadHljs() {
    if (window.hljs) return Promise.resolve(window.hljs);
    if (aichatHljsPromise) return aichatHljsPromise;
    aichatHljsPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/vendor/highlight.min.js';
        s.onload = () => resolve(window.hljs);
        s.onerror = () => reject(new Error('highlight.js 加载失败'));
        document.head.appendChild(s);
    });
    return aichatHljsPromise;
}

function aichatHighlightCode(body) {
    const codes = [...body.querySelectorAll('pre > code')]
        .filter(el => !el.parentElement.closest('.rt-mermaid') && !el.dataset.hlDone);
    if (!codes.length) return;

    aichatLoadHljs().then(hljs => {
        codes.forEach(codeEl => {
            if (codeEl.dataset.hlDone) return;
            codeEl.dataset.hlDone = '1';
            const m = /(?:^|\s)lang-([\w+-]+)/.exec(codeEl.className || '');
            const lang = m ? m[1] : '';
            try {
                if (lang && lang !== 'mermaid' && hljs.getLanguage(lang)) {
                    codeEl.innerHTML = hljs.highlight(codeEl.textContent, { language: lang, ignoreIllegals: true }).value;
                    codeEl.classList.add('hljs');
                } else if (!lang) {
                    const auto = hljs.highlightAuto(codeEl.textContent);
                    // 相关度太低说明猜不出来，保留原样比乱涂颜色好
                    if (auto.relevance >= 5) {
                        codeEl.innerHTML = auto.value;
                        codeEl.classList.add('hljs');
                    }
                }
            } catch (_) {
                /* 高亮失败保持原文 */
            }
        });
    }).catch(() => { /* 库加载失败保持原文 */ });
}

// ==================== Mermaid ====================
//
// 库有 3.5MB，绝大多数回答里没有图，所以只在页面确实出现 ```mermaid 时才加载。
// 渲染失败的图保留原始代码并给出提示——图语法错的时候，看到源码比看到空白有用。

let aichatMermaidPromise = null;
let aichatMermaidSeq = 0;
let aichatThemeObserver = null;

function aichatLoadMermaid() {
    if (window.mermaid) return Promise.resolve(window.mermaid);
    if (aichatMermaidPromise) return aichatMermaidPromise;
    aichatMermaidPromise = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '/vendor/mermaid.min.js';
        s.onload = () => {
            try {
                const isLight = document.documentElement.getAttribute('data-theme') === 'light';
                window.mermaid.initialize({
                    startOnLoad: false,
                    securityLevel: 'strict',   // 图内不允许脚本/HTML
                    theme: isLight ? 'default' : 'dark',
                    // 图必须跟页面同色，否则白主题里会嵌一块深色图
                    themeVariables: isLight
                        ? { background: '#ffffff', primaryColor: '#eef1f6', primaryTextColor: '#1f2328',
                            primaryBorderColor: '#d0d7de', lineColor: '#57606a', textColor: '#1f2328' }
                        : { background: '#0d1117', primaryColor: '#1c2128', primaryTextColor: '#e6edf3',
                            primaryBorderColor: '#30363d', lineColor: '#8b949e', textColor: '#e6edf3' },
                    fontFamily: 'inherit'
                });
                resolve(window.mermaid);
            } catch (e) { reject(e); }
        };
        s.onerror = () => reject(new Error('mermaid 加载失败'));
        document.head.appendChild(s);
    });
    return aichatMermaidPromise;
}

/**
 * 主题切换后重建已渲染的图。
 *
 * mermaid 的配色在 initialize() 时就烘进 SVG 了，切主题不会自动变，
 * 白主题里留着深色图会像贴了块黑胶布。所以监听 data-theme，���清重画。
 */
function aichatWatchTheme() {
    if (aichatThemeObserver || typeof MutationObserver === 'undefined') return;
    let last = document.documentElement.getAttribute('data-theme');
    aichatThemeObserver = new MutationObserver(() => {
        const now = document.documentElement.getAttribute('data-theme');
        if (now === last) return;
        last = now;
        if (!window.mermaid) return;   // 没用过图就不用管
        aichatReinitMermaid();
        document.querySelectorAll('.rt-mermaid').forEach(wrap => {
            const src = wrap._aichatSrc;
            if (!src) return;
            wrap.classList.remove('is-error');
            wrap.innerHTML = '<div class="rt-mermaid-graph"></div>';
            aichatDrawMermaid(wrap, src);
        });
    });
    aichatThemeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

function aichatReinitMermaid() {
    const isLight = document.documentElement.getAttribute('data-theme') === 'light';
    try {
        window.mermaid.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: isLight ? 'default' : 'dark',
            themeVariables: isLight
                ? { background: '#ffffff', primaryColor: '#eef1f6', primaryTextColor: '#1f2328',
                    primaryBorderColor: '#d0d7de', lineColor: '#57606a', textColor: '#1f2328' }
                : { background: '#0d1117', primaryColor: '#1c2128', primaryTextColor: '#e6edf3',
                    primaryBorderColor: '#30363d', lineColor: '#8b949e', textColor: '#e6edf3' },
            fontFamily: 'inherit'
        });
    } catch (_) { /* 忽略 */ }
}

/** 把 body 里所有 ```mermaid 代码块渲染成图（幂等，已渲染的跳过） */
function aichatRenderMermaid(body) {
    const blocks = [...body.querySelectorAll('pre > code.lang-mermaid')];
    if (!blocks.length) return;

    aichatLoadMermaid().then(() => {
        blocks.forEach(codeEl => {
            if (codeEl.closest('.rt-mermaid') || codeEl.dataset.mermaidDone) return;
            const pre = codeEl.parentElement;
            const src = codeEl.textContent;

            const wrap = document.createElement('div');
            wrap.className = 'rt-mermaid';
            wrap._aichatSrc = src;   // 供主题切换时重画
            wrap.appendChild(Object.assign(document.createElement('div'), { className: 'rt-mermaid-graph' }));
            pre.replaceWith(wrap);

            codeEl.dataset.mermaidDone = '1';
            aichatDrawMermaid(wrap, src);
        });
    }).catch(() => {
        // 库加载不出来就保持代码块原样，不做破坏性处理
    });
}

/** 在给定的 .rt-mermaid 容器里画图；失败则退回显示源码 */
function aichatDrawMermaid(wrap, src) {
    const holder = wrap.querySelector('.rt-mermaid-graph');
    if (!holder || !window.mermaid) return;
    const id = `rtMermaid${++aichatMermaidSeq}`;
    try {
        window.mermaid.render(id, src).then(({ svg }) => {
            holder.innerHTML = svg;
        }).catch(err => aichatMermaidFallback(wrap, src, err));
    } catch (err) {
        aichatMermaidFallback(wrap, src, err);
    }
}

function aichatMermaidFallback(wrap, src, err) {
    const msg = (err && err.message) || '图渲染失败';
    wrap.classList.add('is-error');
    wrap.innerHTML = `<div class="rt-mermaid-err">图表渲染失败：${aichatEsc(msg)}</div>`
        + `<pre><code>${aichatEsc(src)}</code></pre>`;
}

/**
 * 是否跟随到底部，取决于「用户有没有自己往上翻」，而不是当前离底部的像素差。
 *
 * 早先用 `scrollHeight - scrollTop - clientHeight < 80` 判断，会在新气泡插入时误判：
 * 插入一条就多出 80+px，差值立刻超过阈值，此后永远不再跟随 —— 表现为「AI 输出时
 * 页面不动」。改成监听用户滚动，把「贴底」记成状态，内容增长时按状态决定。
 */
function aichatBindScroll(box) {
    if (!box || box._aichatScrollBound) return;
    box._aichatScrollBound = true;
    box.addEventListener('scroll', () => {
        // 程序化滚动也会触发 scroll，用 20px 容差把两者区分开
        box._aichatFollowBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 20;
    });
    box._aichatFollowBottom = true;
}

/** 内容变化后调用：用户没主动上翻过就跟到底部 */
function aichatScrollIfNearBottom(box) {
    aichatBindScroll(box);
    if (box._aichatFollowBottom !== false) {
        box.scrollTop = box.scrollHeight;
        box._aichatFollowBottom = true;
    }
}

// ==================== 消息 ====================

/**
 * 消息渲染分两条路径，各管一段：
 *   - 历史消息：拉 /messages 整段重建（一次性，不需要增量）
 *   - 正在生成：SSE /events 推 message.part.updated，用 part.text 覆盖该消息正文
 * 两者都按 messageID 定位 DOM，所以增量更新不会和重建打架。
 */
async function aichatLoadMessages() {
    if (!aichatCurrentCid) return;
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    const cid = aichatCurrentCid;
    // 换会话：清掉上一会话累积的历史，从最新一页重新开始
    aichatLoadedMessages = [];
    aichatHasMoreHistory = false;
    aichatLoadingHistory = false;
    try {
        const qs = new URLSearchParams({ limit: String(AICHAT_PAGE_SIZE) });
        const resp = await fetch(`/api/ai/sessions/${encodeURIComponent(cid)}/messages?${qs.toString()}` + aichatWsQuery('&'));
        const data = await resp.json();
        if (!resp.ok) {
            if (cid !== aichatCurrentCid) return;
            aichatRenderMessagesError(box, resp.status, data);
            // 503 多半是执行机 codex 桥被读挂了，触发探活让顶部显示恢复进度
            if (resp.status >= 500) aichatCheckCodexHealth();
            return;
        }
        if (data.codex_recovered) {
            aichatShowCodexBanner('warn', '执行机的 codex 连接断开过，平台已自动重启并恢复连接；'
                + '断开期间正在执行的任务可能需要重新发起。', 10000);
        }
        // 等待期间用户可能已经切到别的会话，旧请求的结果不能写进新会话的框
        if (cid !== aichatCurrentCid) return;
        const msgs = aichatNormalizeMessages(data);
        aichatLoadedMessages = msgs.slice();
        // 拿满一页说明可能还有更早的；不满一页就是到头了
        aichatHasMoreHistory = msgs.length >= AICHAT_PAGE_SIZE;
        // 逐条对齐而不是整段重建：SSE 已经把部分正文画上去时，重建会让文字闪一下，
        // 滚动位置也会跳。只有内容真的变了的节点才改。
        aichatReconcile(box, aichatLoadedMessages);
        // 工具调用的历史：reconcile 只对齐文本，切走后回来工具卡片会消失。
        // 按消息把 parts 里的 tool 重新铺一遍。
        aichatReplayTools(box, aichatLoadedMessages);
        aichatScrollIfNearBottom(box);
        aichatBindHistoryLoad(box);
    } catch (err) {
        /* 加载失败静默，SSE 仍可能把新内容推上来 */
    }
}

/**
 * 刷新最新一页（AI 完成一轮后回读），保留已向上翻出来的历史。
 *
 * 与 aichatLoadMessages 的区别：那个是"换会话/首次打开"，会清空重来；
 * 这里是同一个会话内的刷新，用户翻上去的历史不能被丢掉。
 *
 * 合并规则：最新一页里出现过的消息以新内容为准（可能补全了正文），
 * 更早的已加载消息原样保留在前面。
 */
async function aichatReloadLatest() {
    if (!aichatCurrentCid) return;
    const box = document.getElementById('aichat-messages');
    if (!box) return;
    const cid = aichatCurrentCid;
    try {
        const qs = new URLSearchParams({ limit: String(AICHAT_PAGE_SIZE) });
        const resp = await fetch(`/api/ai/sessions/${encodeURIComponent(cid)}/messages?${qs.toString()}` + aichatWsQuery('&'));
        if (!resp.ok) {
            // 刷新失败不覆盖现有内容——用户可能正在看翻出来的历史
            if (resp.status >= 500) aichatCheckCodexHealth();
            return;
        }
        const latest = aichatNormalizeMessages(await resp.json());
        if (cid !== aichatCurrentCid) return;

        const latestIds = new Set(latest.map(aichatMessageId));
        const firstLatestIdx = aichatLoadedMessages.findIndex(m => latestIds.has(aichatMessageId(m)));
        // 中间有断开（比如最新一页比已加载的更早）时，说明历史跨度不足以拼，
        // 直接以最新一页为准，避免拼出重复或错序
        const olderKept = firstLatestIdx > 0
            ? aichatLoadedMessages.slice(0, firstLatestIdx)
            : [];
        aichatLoadedMessages = olderKept.concat(latest);

        aichatReconcile(box, aichatLoadedMessages);
        aichatReplayTools(box, aichatLoadedMessages);
        aichatScrollIfNearBottom(box);
        aichatBindHistoryLoad(box);
    } catch (err) {
        /* 刷新失败静默，SSE 仍可能把新内容推上来 */
    }
}

/**
 * 向上滚到顶时加载更早的一页。
 *
 * 设备侧只认 ?before=<messageId>（带上它返回该条之前的更早消息），
 * 所以游标取当前已加载的第一条消息 id。
 *
 * 拼到前面之后必须整段重建 DOM：aichatReconcile 按索引位置对齐节点，
 * 直接往前插会让每一条错位一格。重建后用"重建前首条消息节点的新偏移"
 * 把滚动位置钉住，视觉上不跳。
 */
function aichatBindHistoryLoad(box) {
    if (!box || box._aichatHistoryBound) return;
    box._aichatHistoryBound = true;
    box.addEventListener('scroll', () => {
        if (box.scrollTop > 40) return;
        if (!aichatHasMoreHistory || aichatLoadingHistory) return;
        aichatLoadOlderMessages();
    });
}

async function aichatLoadOlderMessages() {
    const box = document.getElementById('aichat-messages');
    if (!box || aichatLoadingHistory || !aichatHasMoreHistory) return;
    const cid = aichatCurrentCid;
    const firstMid = aichatMessageId(aichatLoadedMessages[0]);
    if (!firstMid) { aichatHasMoreHistory = false; return; }

    aichatLoadingHistory = true;
    const marker = box.querySelector('.rt-history-more');
    if (marker) marker.textContent = '正在加载更早的消息…';

    // 记下"重建前首条消息在当前视口里的位置"，重建后按这个位置回正
    const anchorEl = box.querySelector('.rt-msg');
    const anchorOffset = anchorEl ? anchorEl.getBoundingClientRect().top - box.getBoundingClientRect().top : 0;

    try {
        const qs = new URLSearchParams({ limit: String(AICHAT_PAGE_SIZE), before: firstMid });
        const resp = await fetch(`/api/ai/sessions/${encodeURIComponent(cid)}/messages?${qs.toString()}` + aichatWsQuery('&'));
        if (cid !== aichatCurrentCid) return;
        if (!resp.ok) {
            if (marker) marker.textContent = '加载更早的消息失败，向上滚动重试';
            return;
        }
        const older = aichatNormalizeMessages(await resp.json());
        if (cid !== aichatCurrentCid) return;
        if (!older.length) {
            aichatHasMoreHistory = false;
            if (marker) marker.textContent = '没有更早的消息了';
            return;
        }
        aichatHasMoreHistory = older.length >= AICHAT_PAGE_SIZE;

        // 拼到前面并按 messageId 去重（设备可能在边界重复返回同一条）
        const seen = new Set(aichatLoadedMessages.map(aichatMessageId));
        const prepend = older.filter(m => {
            const mid = aichatMessageId(m);
            return mid && !seen.has(mid);
        });
        aichatLoadedMessages = prepend.concat(aichatLoadedMessages);

        aichatReconcile(box, aichatLoadedMessages);
        aichatReplayTools(box, aichatLoadedMessages);
        aichatRenderHistoryMarker(box);

        // 把原来那条消息拉回原位。
        // 注意要用"新增了几个气泡"而不是 prepend.length：reconcile 会过滤掉没有正文的
        // 纯工具调用消息，那些不产生气泡，按 prepend.length 会多算、位置回不正。
        const prependBubbles = prepend.filter(m => aichatMessageText(m)).length;
        const newAnchor = box.querySelectorAll('.rt-msg')[prependBubbles];
        if (newAnchor) {
            const newOffset = newAnchor.getBoundingClientRect().top - box.getBoundingClientRect().top;
            box.scrollTop += (newOffset - anchorOffset);
        }
    } catch (err) {
        if (marker) marker.textContent = '加载更早的消息失败，向上滚动重试';
    } finally {
        aichatLoadingHistory = false;
    }
}

/** 顶部状态条：还有更早内容时给出提示，到头了就说明已到最早 */
function aichatRenderHistoryMarker(box) {
    const msgCount = box.querySelectorAll('.rt-msg').length;
    let el = box.querySelector('.rt-history-more');
    if (!msgCount) {
        if (el) el.remove();
        return;
    }
    if (!el) {
        el = document.createElement('div');
        el.className = 'rt-history-more';
        box.insertBefore(el, box.firstChild);
    }
    el.textContent = aichatHasMoreHistory ? '向上滚动加载更早的消息' : '已经到最早的记录';
}

/**
 * 会话内容拉不下来时把原因写进消息区。
 *
 * 之前这里直接 return，用户点了旧会话只看到上一会话的内容，以为页面卡死。
 * 503 基本都来自执行机桥接（通常是读一个历史特别大的老会话把读循环撑挂了），
 * 页面同时会显示自动恢复进度，这里先给出人能看懂的解释。
 */
function aichatRenderMessagesError(box, status, data) {
    // detail 才是执行机回的具体原因；error 只是一句泛化的"获取消息失败"
    const detail = (data && (data.detail || data.error)) || `HTTP ${status}`;
    const detailText = typeof detail === 'string' ? detail : JSON.stringify(detail);
    const wrap = document.createElement('div');
    wrap.className = 'rt-msg-error';
    const title = document.createElement('p');
    title.className = 'rt-placeholder';
    title.textContent = status >= 500
        ? '这个会话加载失败：执行机侧的 codex 桥接被中断（历史特别长的会话容易触发）。'
          + '平台正在自动重启执行机，请稍后重试；也可以新建会话继续。'
        : '这个会话加载失败。';
    const sub = document.createElement('p');
    sub.className = 'rt-msg-error-detail';
    sub.textContent = detailText;
    wrap.appendChild(title);
    wrap.appendChild(sub);
    box.innerHTML = '';
    box.appendChild(wrap);
}

/** 把服务端消息列表就地同步到 DOM：按 data-mid 对齐，增删改各管各的 */
function aichatReconcile(box, msgs) {
    const wanted = msgs.map(m => ({
        mid: aichatMessageId(m),
        role: aichatMessageRole(m),
        text: aichatMessageText(m)
    })).filter(x => x.text);

    if (!wanted.length) {
        // 必须无条件清空：新会话/空会话的 /messages 返回 []，
        // 若这里因为"已经有节点"就跳过，上一个会话的内容会一直留在框里。
        box.innerHTML = '<p class="rt-placeholder">暂无消息</p>';
        return;
    }
    // 历史加载提示条不是气泡，重建后要补回来，否则加载过历史就再也看不到它
    aichatRenderHistoryMarker(box);
    const holder = box.querySelector('.rt-placeholder');
    if (holder) holder.remove();

    wanted.forEach((w, i) => {
        let el = box.querySelectorAll('.rt-msg')[i];
        if (!el) {
            el = document.createElement('div');
            el.innerHTML = '<div class="rt-msg-head"></div><div class="rt-msg-body"></div>';
            box.appendChild(el);
        }
        el.className = `rt-msg ${w.role === 'user' ? 'is-user' : 'is-assistant'}`;
        if (w.mid) el.dataset.mid = w.mid;
        const head = el.querySelector('.rt-msg-head');
        // 只改首段文字，不能写 head.textContent —— 那会把 phase 标记一起冲掉
        const label = w.role === 'user' ? '我' : 'AI';
        const first = head.firstChild;
        if (!first || first.nodeType !== 3 || first.nodeValue !== label) {
            if (first && first.nodeType === 3) first.nodeValue = label;
            else head.insertBefore(document.createTextNode(label), head.firstChild);
        }
        // 历史里出现的助手消息都已落定 → 直接标成「回答完毕」；
        // 正在生成的那一轮不算，它的状态由 token/收尾事件驱动。
        if (w.role !== 'user' && !box.classList.contains('is-generating')) {
            el.dataset.phase = 'done';
            let tag = head.querySelector('.rt-msg-phase');
            if (!tag) {
                tag = document.createElement('span');
                tag.className = 'rt-msg-phase';
                head.appendChild(tag);
            }
            if (tag.textContent !== '回答完毕') tag.textContent = '回答完毕';
        }
        // 已经通过 delta 流式画出的内容比服务端快照更长时不要回退，否则文字会往回缩
        const streamed = el._aichatText || '';
        if (streamed.length > w.text.length && streamed.startsWith(w.text)) {
            el.dataset.mid = w.mid || el.dataset.mid || '';
            return;
        }
        if (w.role !== 'user' && streamed && w.text.startsWith(streamed) && w.text.length > streamed.length) {
            // 快照比屏幕上多：补进目标文本，让逐字循环追上去，而不是一下子跳完
            el._aichatText = w.text;
            aichatStartTypewriter();
            return;
        }
        const body = el.querySelector('.rt-msg-body');
        // 只在内容真的变了才写，避免无谓的重排
        if (body.textContent !== w.text) {
            // 这里的调用方是"已落定"的历史/终态消息，可以安全地渲染 markdown
            aichatPaintBody(el, w.text);
            el._aichatText = w.text;
        }
    });

    // 服务端已不再返回的多余节点（换会话、消息被删）移除
    const all = box.querySelectorAll('.rt-msg');
    for (let i = wanted.length; i < all.length; i++) all[i].remove();
}

/** 设备返回可能是数组、{messages}、{data}、或数字键对象，统一成数组 */
function aichatNormalizeMessages(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    if (Array.isArray(data.messages)) return data.messages;
    if (Array.isArray(data.data)) return data.data;
    return Object.keys(data).filter(k => /^\d+$/.test(k))
        .sort((a, b) => Number(a) - Number(b)).map(k => data[k])
        .filter(m => m && typeof m === 'object');
}

function aichatMessageId(m) {
    return (m && m.info && m.info.id) || (m && m.id) || '';
}

function aichatMessageRole(m) {
    return (m && m.info && m.info.role) || (m && m.role) || (m && m.type) || 'assistant';
}

function aichatMessageText(m) {
    // 设备结构：{ info: { role, id }, parts: [{ type, text }] }
    if (Array.isArray(m.parts)) {
        return m.parts.filter(p => !p.type || p.type === 'text')
            .map(p => p.text || '').filter(Boolean).join('\n');
    }
    return m.content || m.text || '';
}

/**
 * 把历史消息里的 tool part 补渲染成卡片。
 *
 * 只处理"有正文"的气泡——纯工具调用、没有任何文本的中间消息不在 reconcile
 * 的渲染范围里（它按 text 过滤），这里也不为它们凭空建气泡，避免和
 * SSE 实时路径产生两套节点。
 */
function aichatReplayTools(box, msgs) {
    for (const m of msgs) {
        const mid = aichatMessageId(m);
        if (!mid) continue;
        const el = box.querySelector(`.rt-msg[data-mid="${CSS.escape(mid)}"]`);
        if (!el) continue;
        const tools = (m.parts || []).filter(p => p && p.type === 'tool');
        for (const p of tools) aichatApplyToolPart(p);
    }
}

/** 按 messageID 取或建一个消息气泡（SSE 增量用） */
function aichatEnsureMsgEl(box, messageId) {
    if (!messageId) return null;
    let el = box.querySelector(`.rt-msg[data-mid="${CSS.escape(messageId)}"]`);
    if (el) return el;
    const holder = box.querySelector('.rt-placeholder');
    if (holder) holder.remove();
    // 真有正文来了，"思考中"占位就该退场
    aichatHideThinking();
    el = document.createElement('div');
    el.className = 'rt-msg is-assistant';
    el.dataset.mid = messageId;
    // 占位气泡刚被删，真气泡接替它继续显示"思考中"，等首个 token 再转流式
    el.dataset.phase = 'thinking';
    el.innerHTML = '<div class="rt-msg-head">AI'
        + '<span class="rt-msg-phase">思考中</span></div>'
        + '<div class="rt-msg-body"></div>';
    el._aichatText = '';
    box.appendChild(el);
    return el;
}

/**
 * 新建会话并选中。
 *
 * @returns {Promise<string|null>} 新会话 id；失败返回 null
 *   （出错时仍会 alert 具体原因，调用方不必再猜"为什么没建成"）
 */
async function aichatNewSession(opts) {
    try {
        // 目录由后端按运行时绑定注入，前端不再传，避免和列表过滤的目录不一致
        const body = {};
        // 维护跳转新建的会话用固定名称（运维经验修改 / 专项检查修改），
        // 下次跳转按名称精确匹配就能复用
        const wantTitle = (opts && opts.title) || '';
        if (wantTitle) body.title = wantTitle;
        const resp = await fetch('/api/ai/sessions' + aichatWsQuery(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const data = await resp.json();
        if (!resp.ok) {
            alert('创建会话失败: ' + (data.error || resp.status));
            return null;
        }
        const cid = data.id || data.session_id || data.cid;
        aichatCurrentCid = cid;
        // 设备的 last_active_at 对空会话不可靠（连建多个会拿到相同时间戳），
        // 本端记住这个新 id 才能保证它稳定排在最前
        aichatPinnedCid = cid;
        await aichatLoadSessions();
        aichatSelectSession(cid);
        return cid;
    } catch (err) {
        alert('创建会话异常: ' + err.message);
        return null;
    }
}

async function aichatSend() {
    const input = document.getElementById('aichat-input');
    if (!input) return;
    if (!aichatCurrentCid) {
        alert('请先选择或新建一个会话');
        return;
    }
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    // 内容清空了，输入框也要收回一行，否则留个空的大框占着位置
    if (typeof input._aichatResetHeight === 'function') input._aichatResetHeight();

    // 用户消息本地先落一个气泡：设备的事件流只推助手消息，不等往返
    const box = document.getElementById('aichat-messages');
    if (box) {
        // 主动发消息就是"我要看最新的"，恢复跟随
        aichatBindScroll(box);
        box._aichatFollowBottom = true;
        const holder = box.querySelector('.rt-placeholder');
        if (holder) holder.remove();
        const el = document.createElement('div');
        el.className = 'rt-msg is-user';
        el.dataset.mid = `local-${Date.now()}`;
        el.innerHTML = '<div class="rt-msg-head">我</div><div class="rt-msg-body"></div>';
        el.querySelector('.rt-msg-body').textContent = text;
        box.appendChild(el);
        box.scrollTop = box.scrollHeight;
    }

    // 发消息前确保事件流是活的：会话 stop 过 / 之前报过错，
    // 引用可能还指向一个已 CLOSED 的 EventSource，不重建就收不到任何事件，
    // 界面会一直卡在"思考中"且显示"未连接"。
    aichatConnectEvents();
    aichatSetGenerating(true);
    // 从发出到设备推第一个 token 之间可能有数秒，这期间界面上必须有事发生，
    // 否则用户以为没发出去。先放一个"思考中"气泡，首帧正文到达时自然被替换。
    aichatShowThinking();
    try {
        const resp = await fetch(`/api/ai/sessions/${encodeURIComponent(aichatCurrentCid)}/prompt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(aichatWsBody({
                parts: [{ type: 'text', text }],
                agent: 'Default'
            }))
        });
        const data = await resp.json();
        if (!resp.ok) {
            aichatHideThinking();
            aichatSetGenerating(false);
            // 会话还在跑：这不是"发送失败"，是平台拦住了。用弹窗说清楚原因，
            // 否则用户会以为网络问题、反复点发送——每次点都会去挤同一个会话。
            if (data.code === 'THREAD_BUSY') {
                aichatShowCodexBanner('warn',
                    '这条会话正在执行上一轮，消息没有发出去。等它跑完再发；'
                    + '现在发会把正在执行的那轮打断。若需要中断，请到 shenma.sangfor.com.cn 处理。', 10000);
                return;
            }
            alert('发送失败: ' + (data.error || resp.status));
        } else if (data.codex_recovered) {
            // 平台识别到 codex 连接断开，已重启执行机 agent 并重试成功。
            // 重启会中断正在跑的会话，必须让用户知道"上一轮可能没跑完"。
            aichatShowCodexBanner('warn', '刚才执行机的 codex 连接断开过，平台已自动重启并重试本次发送；'
                + '中断前正在执行的任务可能需要重新发起。', 10000);
        }
        // 成功时不拉历史：正文由 SSE 增量推上来，拉历史反而会把同一气泡重建一遍
    } catch (err) {
        aichatHideThinking();
        aichatSetGenerating(false);
        alert('发送异常: ' + err.message);
    }
}

function aichatEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ==================== Markdown 渲染 ====================
//
// 只覆盖对话里实际会出现的子集：标题、列表、代码块、行内代码、粗斜体、链接、
// 引用、分隔线、表格。刻意不引第三方库——一个纯函数能覆盖 95% 的场景，
// 而引入 marked + DOMPurify 会让这个页面多出两个需要长期跟进的依赖。
//
// 安全模型：**先整体转义，再做结构替换**。所有用户/模型文本在进入 HTML 前
// 已经是纯转义文本，后面只往里面插入已知安全的标签，因此不会有 XSS 面。
// 链接的 href 额外做协议白名单，挡掉 javascript:。
function aichatInline(escaped) {
    return escaped
        // 行内代码优先：里面的内容不再参与后续替换，用占位符保护起来
        .replace(/`([^`\n]+)`/g, (_, code) => `\u0000IC${aichatPlaceInline(code)}\u0000`)
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
        .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
            (_, text, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`)
        .replace(/\u0000IC(\d+)\u0000/g, (_, i) => `<code>${aichatInlineStore[i]}</code>`);
}

// 行内代码的暂存区：替换期间内容已转义，回填时直接使用
let aichatInlineStore = [];
function aichatPlaceInline(code) {
    aichatInlineStore.push(code);
    return String(aichatInlineStore.length - 1);
}

/** 把已转义的纯文本渲染成 HTML（调用者负责传入转义后的文本） */
function aichatMarkdown(escaped) {
    aichatInlineStore = [];
    const lines = escaped.split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];

        // 代码块 ```lang
        const fence = line.match(/^```\s*([\w+-]*)\s*$/);
        if (fence) {
            const lang = fence[1] || '';
            const buf = [];
            i++;
            while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
            i++; // 跳过结束围栏
            const cls = lang ? ` class="lang-${aichatEsc(lang)}"` : '';
            const attr = lang ? ` data-lang="${aichatEsc(lang)}"` : '';
            out.push(`<pre${attr}><code${cls}>${buf.join('\n')}</code></pre>`);
            continue;
        }

        // 标题
        const h = line.match(/^(#{1,6})\s+(.*)$/);
        if (h) {
            const lv = Math.min(h[1].length + 2, 6); // 页面里 h1/h2 已被占用，整体降两级
            out.push(`<h${lv}>${aichatInline(h[2])}</h${lv}>`);
            i++;
            continue;
        }

        // 分隔线
        if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { out.push('<hr>'); i++; continue; }

        // 引用（连续多行合并）
        if (/^&gt;\s?/.test(line)) {
            const buf = [];
            while (i < lines.length && /^&gt;\s?/.test(lines[i])) {
                buf.push(lines[i].replace(/^&gt;\s?/, ''));
                i++;
            }
            out.push(`<blockquote>${aichatMarkdown(buf.join('\n'))}</blockquote>`);
            continue;
        }

        // 表格：第二行是 |---|---| 才算
        if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1])) {
            const rows = [];
            const head = line;
            i += 2;
            while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) { rows.push(lines[i]); i++; }
            const cells = (r) => r.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim());
            const th = cells(head).map(c => `<th>${aichatInline(c)}</th>`).join('');
            const tb = rows.map(r => `<tr>${cells(r).map(c => `<td>${aichatInline(c)}</td>`).join('')}</tr>`).join('');
            out.push(`<table><thead><tr>${th}</tr></thead><tbody>${tb}</tbody></table>`);
            continue;
        }

        // 有序 / 无序列表（连续的同类行合并成一个列表）
        const ul = /^\s*[-*+]\s+(.*)$/.exec(line);
        const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
        if (ul || ol) {
            const ordered = !!ol;
            const items = [];
            while (i < lines.length) {
                const m = ordered ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[i]) : /^\s*[-*+]\s+(.*)$/.exec(lines[i]);
                if (!m) break;
                items.push(`<li>${aichatInline(m[1])}</li>`);
                i++;
            }
            out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`);
            continue;
        }

        // 空行
        if (!line.trim()) { i++; continue; }

        // 段落：连续非空行合并（保留换行由 CSS white-space 处理）
        const para = [];
        while (i < lines.length && lines[i].trim()
            && !/^```/.test(lines[i]) && !/^#{1,6}\s/.test(lines[i])
            && !/^\s*[-*+]\s+/.test(lines[i]) && !/^\s*\d+[.)]\s+/.test(lines[i])
            && !/^&gt;\s?/.test(lines[i])) {
            para.push(lines[i]);
            i++;
        }
        out.push(`<p>${aichatInline(para.join('<br>'))}</p>`);
    }
    return out.join('');
}

/** 供 DOM 使用：纯文本 → HTML（内部先转义，外部不必再转） */
function aichatRenderMarkdown(text) {
    return aichatMarkdown(aichatEsc(text));
}
