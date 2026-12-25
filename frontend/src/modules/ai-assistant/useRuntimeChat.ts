/**
 * CSC-Codex 运行时会话（左栏会话列表 + 右栏消息流 + 事件流）状态与行为。
 *
 * 数据来源：/api/ai/sessions/**（工作区、会话、消息分页、增删、清理）与
 * /api/ai/sessions/events（EventSource，事件覆盖整个工作空间，只认当前会话）。
 *
 * 关键约定：
 *  - currentCid 同步到 window.aichatCurrentCid，并暴露 window.aichatSelectSession（e2e / 旧调用点）；
 *  - 维护跳转（src=el|sc、thread、prompt、anomaly）按固定标题完全匹配会话，消费后从 hash 摘掉；
 *  - 子会话默认收起，父选中时子会话锁定；批量删除的父子展开由后端负责；
 *  - 消息按 messageId 对账；流式回答用 rAF 逐字吐字，完成后才渲染 Markdown 并增强代码/Mermaid。
 */
import { computed, nextTick, ref } from 'vue';
import { ApiError, apiUrl } from '../../api/client';
import {
  batchDeleteAiSessions,
  createAiSession,
  deleteAiSession,
  getAiRuntimeRows,
  getCodexStatus,
  getSessionMessages,
  listAiSessions,
  listAiWorkspaces,
  postSessionPrompt,
  type AiSessionMessage,
  type AiSessionMessagePart,
  type AiSessionRecord,
  type AiWorkspace,
} from '../../api/aiAssistant';
import type { PendingJump } from './aiAssistantModel';
import {
  AICHAT_CODEX_POLL_MAX,
  AICHAT_CODEX_POLL_MS,
  AICHAT_PAGE_SIZE,
  AICHAT_RECONNECT_DELAY_MS,
  EXPERIENCE_SESSION_TITLE,
  RT_SIDEBAR_MIN,
  RT_SIDEBAR_W_KEY,
  SPECIAL_CHECK_SESSION_TITLE,
  childLabel,
  escapeHtml,
  filterGroups,
  filteredSessions,
  groupSessions,
  messageId,
  messageRole,
  messageText,
  normalizeMessages,
  normalizeSessions,
  orderSessions,
  parentIdOf,
  runtimeMarkdown,
  sessionActiveAt,
  sessionCid,
  sessionMatchesQuery,
  sessionTitle,
  toolPartsOf,
} from './aiAssistantModel';
import { highlightCode, renderMermaid, watchMermaidTheme } from './runtimeEnhance';

export interface RuntimeTool {
  call: string;
  name: string;
  headline: string;
  inputText: string;
  output: string;
  phase: 'waiting' | 'streaming' | 'done' | 'error';
  stateText: string;
  durMs: number;
  isMulti: boolean;
  cmdOpen: boolean;
  outOpen: boolean;
  settled: boolean;
}

export interface RuntimeMessage {
  key: number;
  mid: string;
  role: 'user' | 'assistant';
  /** 完整文本目标（typewriter 的终点；SSE delta 累加到这里） */
  text: string;
  /** 当前屏幕显示文本（逐字动画期间是 text 的前缀） */
  shown: string;
  /** true 时正文按 Markdown 渲染；流式期间为纯文本 */
  md: boolean;
  phase: '' | 'thinking' | 'streaming' | 'done';
  pending: boolean;
  tools: RuntimeTool[];
  toolsOpen: boolean;
  toolsFoldInitialized?: boolean;
}

type StreamState = 'live' | 'retry' | 'off';
type RuntimeKind = 'idle' | 'ok' | 'warn' | 'error';

interface CodexBannerState {
  visible: boolean;
  kind: 'warn' | 'ok' | 'error';
  text: string;
}

export interface SessionRowInfo {
  cid: string;
  fullTitle: string;
  title: string;
  state: string;
  liveBusy: boolean;
  active: boolean;
  isChild: boolean;
  hasKids: boolean;
  isExpanded: boolean;
  kidCount: number;
  locked: boolean;
  checked: boolean;
  selectable: boolean;
}

const RUNTIME_ROWS_PLACEHOLDER = '请选择一个会话';

function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function errPayload(err: unknown): Record<string, unknown> {
  if (err instanceof ApiError && err.payload && typeof err.payload === 'object') {
    return err.payload as Record<string, unknown>;
  }
  return {};
}

function errStatus(err: unknown): number {
  return err instanceof ApiError ? err.status : 0;
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

function readSavedSidebarWidth(): number {
  try {
    const n = parseInt(localStorage.getItem(RT_SIDEBAR_W_KEY) || '', 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

function rememberSidebarWidth(width: number): void {
  try {
    localStorage.setItem(RT_SIDEBAR_W_KEY, String(Math.round(width)));
  } catch {
    /* 存不了只在本次会话生效 */
  }
}

export function useRuntimeChat() {
  // ===== 工作区 / 运行时 =====
  const workspaces = ref<AiWorkspace[]>([]);
  const workspaceAgentId = ref('');
  const runtimeInfo = ref<AiWorkspace | null>(null);
  const runtimeStatus = ref<{ kind: RuntimeKind; text: string }>({ kind: 'idle', text: '未初始化' });
  const streamState = ref<StreamState>('off');
  const codexBanner = ref<CodexBannerState>({ visible: false, kind: 'warn', text: '' });

  // ===== 会话列表 =====
  const sessions = ref<AiSessionRecord[]>([]);
  const sessionsDirectory = ref('');
  const listLoading = ref(false);
  const listError = ref('');
  const currentCid = ref<string | null>(null);
  const pinnedCid = ref<string | null>(null);
  const query = ref('');
  const expandedParents = ref<Set<string>>(new Set());
  const batchMode = ref(false);
  const batchSelected = ref<Set<string>>(new Set());
  const batchDeleting = ref(false);
  const liveStates = ref<Map<string, 'busy' | 'idle'>>(new Map());

  // ===== 消息区 =====
  const messages = ref<RuntimeMessage[]>([]);
  const placeholder = ref('选择或新建一个会话开始对话');
  const boxError = ref<{ title: string; detail: string } | null>(null);
  const generating = ref(false);
  const thinking = ref(false);
  const hasMoreHistory = ref(false);
  const loadingHistory = ref(false);
  const historyMarkerText = ref<string | null>(null);
  const draft = ref('');
  let loadedMessages: AiSessionMessage[] = [];

  // ===== 侧栏宽度 =====
  const sidebarWidth = ref(0);

  let messagesBox: HTMLElement | null = null;
  let draftBox: HTMLTextAreaElement | null = null;
  let layoutBox: HTMLElement | null = null;
  let eventSource: EventSource | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  let typeRaf: number | null = null;
  let bootLoad: Promise<void> | null = null;
  let pendingThread: string | null = null;
  let pendingToken: string | null = null;
  let runtimeInitialized = false;
  let stopThemeWatch: (() => void) | null = null;
  let msgSeq = 0;
  let sessionsSeq = 0;
  let sessionsLoadSeq = 0;
  let followBottom = true;
  let codexWatchTimer: ReturnType<typeof setTimeout> | null = null;
  let codexWatchCount = 0;
  let codexBannerTimer: ReturnType<typeof setTimeout> | null = null;
  let dragCleanup: (() => void) | null = null;

  const workspaceOptions = computed(() =>
    workspaces.value.map((w) => ({
      value: String(w.workspace_agent_id),
      label: `${w.name || w.workspace_name || ''}${w.is_builtin ? '（预置）' : ''}`,
    })),
  );

  const orderedSessions = computed(() => orderSessions(sessions.value, pinnedCid.value));

  const groups = computed(() => {
    const q = (query.value || '').trim().toLowerCase();
    const list = filterGroups(groupSessions(orderedSessions.value), q);
    return list.map((g) => {
      const cid = sessionCid(g.session);
      const hasActiveChild = g.children.some((c) => sessionCid(c) === currentCid.value);
      const expanded = expandedParents.value.has(cid) || hasActiveChild || (!!q && g.children.length > 0);
      return { cid, session: g.session, children: g.children, expanded };
    });
  });

  const listTotal = computed(() => filteredSessions(sessions.value, query.value, pinnedCid.value).length);
  const batchCount = computed(() => batchSelected.value.size);
  const batchAllChecked = computed(() => listTotal.value > 0 && batchCount.value >= listTotal.value);
  const batchAllIndeterminate = computed(() => batchCount.value > 0 && batchCount.value < listTotal.value);
  const hasSessions = computed(() => sessions.value.length > 0);
  const noSearchMatch = computed(() => sessions.value.length > 0 && groups.value.length === 0);
  const historyMarker = computed(() => historyMarkerText.value
    ?? (hasMoreHistory.value ? '向上滚动加载更早的消息' : '已经到最早的记录'));

  function setRuntimeStatus(kind: RuntimeKind, text: string): void {
    runtimeStatus.value = { kind, text };
  }

  function setStreamState(kind: StreamState): void {
    streamState.value = kind;
  }

  function setCurrentCid(cid: string | null): void {
    currentCid.value = cid;
    window.aichatCurrentCid = cid;
  }

  function childrenOf(cid: string): AiSessionRecord[] {
    return sessions.value.filter((s) => parentIdOf(s) === cid);
  }

  function parentSelected(s: AiSessionRecord): boolean {
    const p = parentIdOf(s);
    return !!(p && batchSelected.value.has(p));
  }

  /** 选中集合剔除已不在列表的会话，并给已选父会话补齐子会话 */
  function sanitizeBatchSelection(): void {
    const present = new Set(sessions.value.map(sessionCid).filter(Boolean));
    const next = new Set<string>();
    for (const cid of batchSelected.value) {
      if (present.has(cid)) next.add(cid);
    }
    for (const cid of [...next]) {
      for (const c of childrenOf(cid)) {
        const ccid = sessionCid(c);
        if (ccid) next.add(ccid);
      }
    }
    if (next.size !== batchSelected.value.size || [...next].some((c) => !batchSelected.value.has(c))) {
      batchSelected.value = next;
    }
  }

  function rowInfo(s: AiSessionRecord, depth: number, childCount: number, expanded: boolean): SessionRowInfo {
    const cid = sessionCid(s);
    const hasKids = !depth && childCount > 0;
    const isExpanded = hasKids && !!expanded;
    const live = liveStates.value.get(cid);
    const state = live === 'busy' ? '运行中'
      : live === 'idle' ? ''
        : String(s.state || s.status || '');
    const isChild = depth > 0;
    return {
      cid,
      fullTitle: sessionTitle(s),
      title: isChild ? childLabel(s) : sessionTitle(s),
      state,
      liveBusy: live === 'busy',
      active: cid === currentCid.value,
      isChild,
      hasKids,
      isExpanded,
      kidCount: childCount,
      locked: batchMode.value && parentSelected(s),
      checked: batchMode.value && batchSelected.value.has(cid),
      selectable: batchMode.value,
    };
  }

  function toggleChildren(cid: string): void {
    if (!cid) return;
    const next = new Set(expandedParents.value);
    if (next.has(cid)) next.delete(cid);
    else next.add(cid);
    expandedParents.value = next;
  }

  function toggleBatchMode(on?: boolean): void {
    batchMode.value = typeof on === 'boolean' ? on : !batchMode.value;
    batchSelected.value = new Set();
  }

  function togglePick(cid: string, checked: boolean): void {
    if (!cid) return;
    const s = sessions.value.find((x) => sessionCid(x) === cid);
    if (s && parentSelected(s)) return;
    const next = new Set(batchSelected.value);
    if (checked) {
      next.add(cid);
      for (const c of childrenOf(cid)) {
        const ccid = sessionCid(c);
        if (ccid) next.add(ccid);
      }
    } else {
      next.delete(cid);
      for (const c of childrenOf(cid)) {
        const ccid = sessionCid(c);
        if (ccid) next.delete(ccid);
      }
    }
    batchSelected.value = next;
  }

  function toggleSelectAll(on: boolean): void {
    if (!on) {
      batchSelected.value = new Set();
      return;
    }
    const next = new Set<string>();
    for (const s of filteredSessions(sessions.value, query.value, pinnedCid.value)) {
      const cid = sessionCid(s);
      if (cid) next.add(cid);
    }
    batchSelected.value = next;
  }

  function searchSessions(value: string): void {
    query.value = String(value || '');
  }

  function clearSessionSearch(): void {
    query.value = '';
    const input = document.getElementById('aichat-session-search') as HTMLInputElement | null;
    if (input) {
      input.value = '';
      input.focus();
    }
  }

  // ===== 运行时状态 / codex 自愈 =====

  function showCodexBanner(kind: 'warn' | 'ok' | 'error', text: string, autoHideMs?: number): void {
    if (codexBannerTimer) {
      clearTimeout(codexBannerTimer);
      codexBannerTimer = null;
    }
    codexBanner.value = { visible: true, kind, text };
    if (autoHideMs) {
      codexBannerTimer = setTimeout(() => {
        codexBannerTimer = null;
        hideCodexBanner();
      }, autoHideMs);
    }
  }

  function hideCodexBanner(): void {
    if (codexBannerTimer) {
      clearTimeout(codexBannerTimer);
      codexBannerTimer = null;
    }
    codexBanner.value = { visible: false, kind: 'warn', text: '' };
  }

  function stopCodexWatch(): void {
    if (codexWatchTimer) {
      clearTimeout(codexWatchTimer);
      codexWatchTimer = null;
    }
    codexWatchCount = 0;
  }

  async function checkCodexHealth(): Promise<void> {
    if (destroyed) return;
    if (codexWatchTimer) return;
    try {
      const data = await getCodexStatus(workspaceAgentId.value);
      if (destroyed) return;
      if (data.recovering) watchCodexRecovery();
    } catch {
      /* 探活失败不打扰用户：会话列表本身可能仍可用 */
    }
  }

  function watchCodexRecovery(): void {
    if (destroyed || codexWatchTimer) return;
    codexWatchCount = 0;
    showCodexBanner('warn', 'codex 连接异常，平台正在自动重启执行机 agent（约 1 分钟内）。'
      + '恢复期间会话历史可能显示不全，请稍候…');
    const tick = async (): Promise<void> => {
      if (destroyed) return;
      codexWatchCount += 1;
      let data: { alive?: boolean } | null = null;
      try {
        data = await getCodexStatus(workspaceAgentId.value);
      } catch {
        /* 网络抖动继续轮询 */
      }
      if (destroyed) return;
      if (data && data.alive) {
        stopCodexWatch();
        showCodexBanner('ok', 'codex 连接已恢复，正在刷新会话列表…');
        await loadSessions();
        if (destroyed) return;
        codexBannerTimer = setTimeout(() => {
          codexBannerTimer = null;
          hideCodexBanner();
        }, 4000);
        return;
      }
      if (codexWatchCount >= AICHAT_CODEX_POLL_MAX) {
        stopCodexWatch();
        showCodexBanner('error', 'codex 连接自动恢复未成功。请稍后点「刷新」重试；'
          + '若持续失败，请联系管理员检查执行机。');
        return;
      }
      codexWatchTimer = setTimeout(() => {
        void tick();
      }, AICHAT_CODEX_POLL_MS);
    };
    codexWatchTimer = setTimeout(() => {
      void tick();
    }, AICHAT_CODEX_POLL_MS);
  }

  // ===== 工作区 / 运行时接口 =====

  async function loadRuntime(): Promise<void> {
    try {
      const data = await getAiRuntimeRows();
      const list = (data.runtimes || []).filter((r) => r.init_status === 'ok');
      const chosen = workspaceAgentId.value
        ? list.find((r) => String(r.workspace_agent_id) === String(workspaceAgentId.value))
        : null;
      runtimeInfo.value = chosen || list[0] || null;
      if (!runtimeInfo.value) {
        setRuntimeStatus('warn', '未初始化 · 请先在设置页初始化一个工作区');
      }
    } catch {
      setRuntimeStatus('error', '工作区状态获取失败');
    }
  }

  function openInShenma(): void {
    const info = runtimeInfo.value;
    if (!info || !info.session_url) {
      window.alert('暂无可用运行时，请先初始化 csc');
      return;
    }
    window.open(info.session_url, '_blank', 'noopener,noreferrer');
  }

  async function loadWorkspaces(): Promise<void> {
    try {
      const data = await listAiWorkspaces();
      workspaces.value = Array.isArray(data.workspaces) ? data.workspaces : [];
    } catch {
      workspaces.value = [];
    }
    const cur = workspaceAgentId.value;
    const stillThere = workspaces.value.some((w) => String(w.workspace_agent_id) === String(cur));
    if (!stillThere) {
      workspaceAgentId.value = workspaces.value.length ? String(workspaces.value[0].workspace_agent_id) : '';
    }
    const w = workspaces.value.find((x) => String(x.workspace_agent_id) === String(workspaceAgentId.value));
    if (w) setRuntimeStatus('ok', `${w.name || w.workspace_name || ''} · ${w.cloud_ip || ''}`);
    else setRuntimeStatus('warn', '未初始化 · 请先在设置页初始化一个工作区');
  }

  // ===== 会话列表 =====

  async function loadSessions(): Promise<void> {
    const seq = ++sessionsSeq;
    const loadSeq = ++sessionsLoadSeq;
    const ws = workspaceAgentId.value;
    listLoading.value = true;
    listError.value = '';
    try {
      const data = await listAiSessions(ws);
      if (seq !== sessionsSeq || ws !== workspaceAgentId.value) return;
      sessions.value = normalizeSessions(data);
      sessionsDirectory.value = typeof data.directory === 'string' ? data.directory : '';
      setRuntimeStatus('ok', '执行机在线');
      const nextLive = new Map(liveStates.value);
      for (const s of sessions.value) {
        const cid = sessionCid(s);
        if (cid && !nextLive.has(cid)) nextLive.set(cid, 'idle');
      }
      liveStates.value = nextLive;
      sanitizeBatchSelection();
      if (!currentCid.value && sessions.value.length && !pendingThread) {
        void selectSession(sessionCid(orderSessions(sessions.value, pinnedCid.value)[0]));
      }
      void checkCodexHealth();
    } catch (err) {
      if (seq !== sessionsSeq || ws !== workspaceAgentId.value) return;
      sessions.value = [];
      sanitizeBatchSelection();
      if (err instanceof ApiError) {
        const payload = errPayload(err);
        if (payload.code === 'DEVICE_OFFLINE') setRuntimeStatus('error', '执行机离线');
        listError.value = String(payload.error || '加载失败');
      } else {
        listError.value = `加载失败：${errText(err)}`;
      }
    } finally {
      if (loadSeq === sessionsLoadSeq) listLoading.value = false;
    }
  }

  async function refreshSessionTitles(): Promise<void> {
    const seq = ++sessionsSeq;
    const ws = workspaceAgentId.value;
    try {
      const data = await listAiSessions(ws);
      if (seq !== sessionsSeq || ws !== workspaceAgentId.value) return;
      sessions.value = normalizeSessions(data);
      sanitizeBatchSelection();
    } catch {
      /* 标题刷新失败不影响对话本身 */
    }
  }

  async function refreshSessions(): Promise<void> {
    await loadSessions();
  }

  async function switchWorkspace(value: string): Promise<void> {
    workspaceAgentId.value = value || '';
    closeEvents();
    setCurrentCid(null);
    sessions.value = [];
    sessionsDirectory.value = '';
    messages.value = [];
    boxError.value = null;
    placeholder.value = RUNTIME_ROWS_PLACEHOLDER;
    historyMarkerText.value = null;
    loadedMessages = [];
    hasMoreHistory.value = false;
    loadingHistory.value = false;
    setGenerating(false);
    const w = workspaces.value.find((x) => String(x.workspace_agent_id) === String(workspaceAgentId.value));
    if (w) setRuntimeStatus('ok', `${w.name || w.workspace_name || ''} · ${w.cloud_ip || ''}`);
    await loadRuntime();
    await loadSessions();
  }

  async function newSession(opts?: { title?: string }): Promise<string | null> {
    try {
      const body: Record<string, unknown> = {};
      const wantTitle = opts?.title || '';
      if (wantTitle) body.title = wantTitle;
      const data = await createAiSession(workspaceAgentId.value, body);
      const cid = data.id || data.session_id || data.cid || '';
      setCurrentCid(cid);
      pinnedCid.value = cid;
      await loadSessions();
      await selectSession(cid);
      return cid || null;
    } catch (err) {
      const prefix = err instanceof ApiError ? '创建会话失败: ' : '创建会话异常: ';
      window.alert(`${prefix}${errText(err)}`);
      return null;
    }
  }

  function showDeleteFailures(failed: { title?: string; cid?: string; error?: string }[]): void {
    const rows = failed.slice(0, 10).map((f) => `· ${f.title || f.cid || ''}\n  ${f.error || '未知原因'}`);
    const extra = failed.length > 10 ? `\n\n…另有 ${failed.length - 10} 个` : '';
    window.alert(`以下 ${failed.length} 个会话删除失败：\n\n${rows.join('\n\n')}${extra}`);
  }

  async function batchDelete(): Promise<void> {
    const cids = [...batchSelected.value];
    if (!cids.length) {
      window.showToast?.('请先选择要删除的会话', 'error');
      return;
    }
    const selectedParents = sessions.value
      .filter((s) => cids.includes(sessionCid(s)) && !parentIdOf(s)).length;
    const hint = selectedParents
      ? `\n\n其中 ${selectedParents} 个是主会话，它们下面的子会话会一并删除。`
      : '';
    if (!window.confirm(`确定删除选中的 ${cids.length} 个会话？${hint}\n\n此操作不可恢复。`)) return;
    batchDeleting.value = true;
    try {
      const out = await batchDeleteAiSessions(cids, workspaceAgentId.value);
      const deleted = out.deleted || [];
      const failed = out.failed || [];
      if (!failed.length) {
        window.showToast?.(`已删除 ${deleted.length} 个会话`, 'success');
      } else {
        window.showToast?.(`${deleted.length} 个删除成功，${failed.length} 个失败`, 'error');
        showDeleteFailures(failed);
      }
      if (currentCid.value && deleted.includes(currentCid.value)) {
        closeEvents();
        setGenerating(false);
        thinking.value = false;
        setCurrentCid(null);
        messages.value = [];
        placeholder.value = RUNTIME_ROWS_PLACEHOLDER;
        boxError.value = null;
        historyMarkerText.value = null;
        loadedMessages = [];
        hasMoreHistory.value = false;
        loadingHistory.value = false;
      }
      batchSelected.value = new Set();
      await loadSessions();
    } catch (err) {
      if (err instanceof ApiError) window.showToast?.(err.message || '批量删除失败', 'error');
      else window.showToast?.(`批量删除失败: ${errText(err)}`, 'error');
    } finally {
      batchDeleting.value = false;
    }
  }

  async function deleteSession(cid: string): Promise<void> {
    const s = sessions.value.find((x) => sessionCid(x) === cid);
    const title = s ? sessionTitle(s) : cid;
    if (!window.confirm(`确定删除会话「${title}」吗？\n\n注意：这会同时删除 CSC-Codex 工作流 web 上的该会话，且无法恢复。`)) return;
    try {
      await deleteAiSession(cid, workspaceAgentId.value);
      if (currentCid.value === cid) {
        closeEvents();
        setGenerating(false);
        thinking.value = false;
        setCurrentCid(null);
        messages.value = [];
        placeholder.value = RUNTIME_ROWS_PLACEHOLDER;
        boxError.value = null;
        historyMarkerText.value = null;
        loadedMessages = [];
        hasMoreHistory.value = false;
        loadingHistory.value = false;
      }
      await loadSessions();
    } catch (err) {
      if (err instanceof ApiError) {
        window.alert(`删除失败: ${err.message}`);
        const status = errStatus(err);
        if (status === 409 || status >= 500) {
          void checkCodexHealth();
          await loadSessions();
        }
      } else {
        window.alert(`删除异常: ${errText(err)}`);
      }
    }
  }

  // ===== 事件流 =====

  function closeEvents(): void {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    setStreamState('off');
  }

  function connectEvents(): void {
    if (typeof EventSource === 'undefined' || destroyed) return;
    if (eventSource && eventSource.readyState !== EventSource.CLOSED) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (eventSource) {
      eventSource.close();
      eventSource = null;
    }
    const params: Record<string, string> = {};
    if (workspaceAgentId.value) params.workspace_agent_id = workspaceAgentId.value;
    const product = window.PlatformProduct?.current();
    if (product) {
      if (!currentCid.value) return;
      params.session_id = currentCid.value;
      params.platform_product = product;
    }
    const es = new EventSource(apiUrl('/api/ai/sessions/events', params));
    eventSource = es;
    es.onopen = () => setStreamState('live');
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        setStreamState('retry');
        if (eventSource === es) eventSource = null;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          if (!destroyed && currentCid.value) connectEvents();
        }, AICHAT_RECONNECT_DELAY_MS);
      } else {
        setStreamState('retry');
      }
    };
    es.onmessage = (ev: MessageEvent<string>) => {
      try {
        handleEvent(JSON.parse(ev.data) as { type?: string; properties?: Record<string, unknown> });
      } catch {
        /* 非法事件帧忽略 */
      }
    };
  }

  function handleEvent(evt: { type?: string; properties?: Record<string, unknown> }): void {
    const p = evt?.properties || {};
    const sessionID = typeof p.sessionID === 'string' ? p.sessionID : '';
    // 事件覆盖整个工作空间，只认当前会话
    if (!currentCid.value) return; // 无当前会话时丢弃全部事件
    if (sessionID && sessionID !== currentCid.value) return;
    switch (evt.type) {
      case 'message.updated': {
        const info = (p.info || {}) as { id?: string; role?: string; time?: { completed?: number } };
        if (info.role === 'assistant') ensureMsgEl(info.id);
        if (info.time?.completed) {
          const doneCid = currentCid.value;
          void reloadLatest().then(() => {
            if (currentCid.value === doneCid) setGenerating(false);
          });
          void refreshSessionTitles();
        }
        break;
      }
      case 'message.part.updated':
        applyPart(p.part as AiSessionMessagePart);
        break;
      case 'message.part.delta':
        appendDelta(p as { field?: string; delta?: string; messageID?: string });
        break;
      case 'session.status': {
        const status = (p.status || {}) as { type?: string };
        markSessionLive(sessionID, status.type);
        if (status.type === 'idle') {
          setGenerating(false);
          void reloadLatest();
        } else {
          setGenerating(true);
        }
        break;
      }
      default:
        break;
    }
  }

  function markSessionLive(cid: string, statusType?: string): void {
    if (!cid) return;
    const next = statusType === 'busy' ? 'busy' : 'idle';
    if (currentCid.value && cid !== currentCid.value) {
      if (liveStates.value.get(cid) !== next) {
        const map = new Map(liveStates.value);
        map.set(cid, next);
        liveStates.value = map;
      }
      return;
    }
    if (liveStates.value.get(cid) === next) return;
    const map = new Map(liveStates.value);
    map.set(cid, next);
    liveStates.value = map;
  }

  // ===== 消息渲染 / 流式 =====

  function newMessage(mid: string, role: 'user' | 'assistant'): RuntimeMessage {
    return {
      key: ++msgSeq,
      mid,
      role,
      text: '',
      shown: '',
      md: false,
      phase: '',
      pending: false,
      tools: [],
      toolsOpen: false,
    };
  }

  function findMessage(mid: string): RuntimeMessage | undefined {
    return messages.value.find((m) => m.mid === mid);
  }

  function ensureMsgEl(messageIdValue?: string): RuntimeMessage | null {
    if (!messageIdValue) return null;
    const existing = findMessage(messageIdValue);
    if (existing) return existing;
    placeholder.value = '';
    boxError.value = null;
    thinking.value = false;
    const msg = newMessage(messageIdValue, 'assistant');
    msg.phase = 'thinking';
    messages.value = [...messages.value, msg];
    return findMessage(messageIdValue) || null;
  }

  function lastAssistantMessage(): RuntimeMessage | undefined {
    for (let i = messages.value.length - 1; i >= 0; i -= 1) {
      const m = messages.value[i];
      if (m.role === 'assistant') return m;
    }
    return undefined;
  }

  function markAnswerPhase(phase: 'thinking' | 'streaming' | 'done'): void {
    const msg = lastAssistantMessage();
    if (!msg) return;
    msg.phase = phase;
    if (phase === 'done') msg.pending = false;
  }

  function finishAnswer(): void {
    for (const m of messages.value) {
      if (m.role === 'assistant') {
        m.phase = 'done';
        m.pending = false;
      }
    }
  }

  function commonPrefix(a: string, b: string): number {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i += 1;
    return i;
  }

  function startTypewriter(): void {
    if (typeRaf) return;
    const tick = (): void => {
      typeRaf = null;
      let needMore = false;
      let grew = false;
      for (const msg of messages.value) {
        if (msg.role !== 'assistant') continue;
        if (msg.md && msg.shown === msg.text) continue;
        if (msg.shown === msg.text) continue;
        const target = msg.text;
        const shown = msg.shown;
        if (shown.length >= target.length) continue;
        if (!target.startsWith(shown)) {
          const common = commonPrefix(shown, target);
          if (common > 0) {
            msg.shown = target.slice(0, common);
            msg.md = false;
            needMore = true;
          } else {
            msg.shown = target;
            msg.md = false;
            grew = true;
          }
          continue;
        }
        const backlog = target.length - shown.length;
        const step = Math.min(16, Math.max(2, Math.ceil(backlog * 0.08)));
        msg.shown = shown + target.slice(shown.length, shown.length + step);
        msg.md = false;
        grew = true;
        if (msg.shown.length < target.length) needMore = true;
      }
      if (grew) scrollIfNearBottom();
      if (needMore) typeRaf = requestAnimationFrame(tick);
    };
    typeRaf = requestAnimationFrame(tick);
  }

  function setGenerating(on: boolean): void {
    generating.value = on;
    if (on) return;
    thinking.value = false;
    finishAnswer();
    let changed = false;
    for (const msg of messages.value) {
      if (msg.role !== 'assistant') continue;
      msg.pending = false;
      if (msg.text && (msg.shown !== msg.text || !msg.md)) {
        msg.shown = msg.text;
        msg.md = true;
        changed = true;
      }
    }
    if (changed) enhanceBodies();
  }

  function applyPart(part: AiSessionMessagePart | undefined): void {
    if (!part) return;
    if (part.type === 'tool') {
      applyToolPart(part);
      return;
    }
    if (part.type && part.type !== 'text') return;
    const msg = ensureMsgEl(part.messageID);
    if (!msg) return;
    msg.pending = true;
    if (part.text) {
      msg.text = part.text;
      msg.shown = part.text;
      msg.md = false;
      scrollIfNearBottom();
    }
  }

  function appendDelta(p: { field?: string; delta?: string; messageID?: string }): void {
    if (!p || (p.field && p.field !== 'text')) return;
    const delta = p.delta || '';
    if (!delta) return;
    const msg = ensureMsgEl(p.messageID);
    if (!msg) return;
    msg.pending = true;
    msg.text += delta;
    startTypewriter();
    markAnswerPhase('streaming');
  }

  function createToolState(part: AiSessionMessagePart): RuntimeTool {
    const state = part.state || {};
    const input = state.input || {};
    const headline = String(input.command || input.path || input.query || input.url || '');
    const inputText = headline || (Object.keys(input).length ? JSON.stringify(input, null, 2) : '');
    const name = String(part.tool || state.title || 'tool');
    const isMulti = /\n/.test(headline || inputText) || (headline || '').length > 90;
    return {
      call: String(part.id || ''),
      name,
      headline,
      inputText,
      output: '',
      phase: 'waiting',
      stateText: '等待输出',
      durMs: 0,
      isMulti,
      cmdOpen: false,
      outOpen: false,
      settled: false,
    };
  }

  function applyToolPart(part: AiSessionMessagePart | undefined): void {
    if (!part || !part.id) return;
    const msg = ensureMsgEl(part.messageID);
    if (!msg) return;
    msg.pending = true;
    let tool = msg.tools.find((t) => t.call === String(part.id));
    const isNew = !tool;
    if (!tool) {
      msg.tools.push(createToolState(part));
      tool = msg.tools[msg.tools.length - 1];
      updateToolsFold(msg);
    }
    const state = part.state || {};
    const status = state.status || '';
    const done = status === 'completed' || status === 'error' || status === 'failed';
    const out = state.output;
    const hasOut = out !== null && out !== undefined;
    const phase: RuntimeTool['phase'] = done
      ? (status === 'completed' ? 'done' : 'error')
      : (hasOut ? 'streaming' : 'waiting');

    if (isNew && done) {
      // 历史回放直接落定
      tool.cmdOpen = false;
      tool.outOpen = false;
      tool.settled = true;
    } else if (done && !tool.settled) {
      tool.outOpen = false;
      tool.settled = true;
    }

    const input = state.input || {};
    tool.name = String(part.tool || state.title || 'tool');
    tool.headline = String(input.command || input.path || input.query || input.url || '');
    tool.inputText = tool.headline || (Object.keys(input).length ? JSON.stringify(input, null, 2) : '');
    tool.isMulti = /\n/.test(tool.headline || tool.inputText) || (tool.headline || '').length > 90;
    tool.output = hasOut ? String(out) : '';
    tool.phase = phase;
    const time = state.time || {};
    tool.durMs = time.start && time.end && time.end >= time.start ? time.end - time.start : 0;
    const hasOutput = hasOut && String(out).trim() !== '';
    if (phase === 'done') tool.stateText = '完成';
    else if (phase === 'error') tool.stateText = '失败';
    else if (phase === 'streaming') tool.stateText = `输出中 ${String(out).length} 字`;
    else tool.stateText = '等待输出';
    if (!hasOutput) tool.outOpen = false;

    scrollIfNearBottom();
  }

  /** 工具分组折叠：3 条以上才折叠；首次从 2 条变成 3 条时默认收起，之后保留用户操作 */
  function updateToolsFold(msg: RuntimeMessage): void {
    const n = msg.tools.length;
    if (n <= 2) {
      msg.toolsOpen = true;
      return;
    }
    if (!msg.toolsFoldInitialized) {
      msg.toolsOpen = false;
      msg.toolsFoldInitialized = true;
    }
  }

  function toggleToolsGroup(msg: RuntimeMessage): void {
    msg.toolsOpen = !msg.toolsOpen;
  }

  function toolsHeadText(msg: RuntimeMessage): string {
    const n = msg.tools.length;
    const running = msg.tools.filter((t) => t.phase !== 'done' && t.phase !== 'error').length;
    const failed = msg.tools.filter((t) => t.phase === 'error').length;
    let text = `${n} 次工具调用`;
    if (running) text += ` · ${running} 个进行中`;
    else if (failed) text += ` · ${failed} 个失败`;
    else {
      const ms = msg.tools.map((t) => t.durMs).filter((v) => v > 0);
      if (ms.length) {
        const lo = Math.min(...ms);
        const hi = Math.max(...ms);
        text += ` · ${lo === hi ? formatDur(hi) : `${formatDur(lo)}~${formatDur(hi)}`}`;
      }
    }
    text += msg.toolsOpen ? ' ▴' : ' ▾';
    return text;
  }

  function formatDur(ms: number): string {
    const s = ms / 1000;
    return s >= 10 ? `${Math.round(s)}s` : `${s.toFixed(1)}s`;
  }

  function toggleToolCmd(tool: RuntimeTool): void {
    for (const msg of messages.value) {
      for (const t of msg.tools) {
        if (t === tool) continue;
        t.outOpen = false;
      }
    }
    if (tool.cmdOpen) {
      tool.cmdOpen = false;
      return;
    }
    for (const msg of messages.value) {
      for (const t of msg.tools) {
        if (t !== tool) t.cmdOpen = false;
      }
    }
    tool.cmdOpen = true;
  }

  function toggleToolOut(tool: RuntimeTool): void {
    for (const msg of messages.value) {
      for (const t of msg.tools) {
        if (t !== tool) t.outOpen = false;
      }
    }
    tool.outOpen = !tool.outOpen;
  }

  function closeAllToolDetails(): void {
    for (const msg of messages.value) {
      for (const t of msg.tools) {
        t.outOpen = false;
        t.cmdOpen = false;
      }
    }
  }

  function enhanceBodies(): void {
    void nextTick(() => {
      if (!messagesBox) return;
      messagesBox.querySelectorAll('.rt-msg-body.is-md').forEach((raw) => {
        const body = raw as HTMLElement;
        highlightCode(body);
        renderMermaid(body);
      });
    });
  }

  function bindScroll(box: HTMLElement): void {
    if (box.dataset.aiScrollBound) return;
    box.dataset.aiScrollBound = '1';
    box.addEventListener('scroll', () => {
      followBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 20;
      if (box.scrollTop <= 40 && hasMoreHistory.value && !loadingHistory.value) {
        void loadOlderMessages();
      }
    }, { passive: true });
  }

  function scrollIfNearBottom(): void {
    const box = messagesBox;
    if (!box) return;
    if (followBottom !== false) {
      void nextTick(() => {
        box.scrollTop = box.scrollHeight;
        followBottom = true;
      });
    }
  }

  function setMessagesBox(el: HTMLElement | null): void {
    messagesBox = el;
    if (el) bindScroll(el);
  }

  function setDraftBox(el: HTMLTextAreaElement | null): void {
    draftBox = el;
  }

  function resetDraftHeight(): void {
    if (draftBox) draftBox.style.height = '';
  }

  function onDraftInput(): void {
    if (!draftBox) return;
    draftBox.style.height = 'auto';
    draftBox.style.height = `${draftBox.scrollHeight}px`;
  }

  // ===== 历史 / 对账 =====

  function renderMessagesError(status: number, data: Record<string, unknown>): void {
    const raw = data.detail || data.error || `HTTP ${status}`;
    const detail = typeof raw === 'string' ? raw : JSON.stringify(raw);
    messages.value = [];
    placeholder.value = '';
    boxError.value = {
      title: status >= 500
        ? '这个会话加载失败：执行机侧的 codex 桥接被中断（历史特别长的会话容易触发）。'
          + '平台正在自动重启执行机，请稍后重试；也可以新建会话继续。'
        : '这个会话加载失败。',
      detail,
    };
  }

  async function loadMessages(): Promise<void> {
    const cid = currentCid.value;
    const box = messagesBox;
    if (!cid || !box) return;
    loadedMessages = [];
    hasMoreHistory.value = false;
    loadingHistory.value = false;
    historyMarkerText.value = null;
    try {
      const data = await getSessionMessages(cid, { limit: AICHAT_PAGE_SIZE, workspaceAgentId: workspaceAgentId.value });
      if (cid !== currentCid.value) return;
      if (data.codex_recovered) {
        showCodexBanner('warn', '执行机的 codex 连接断开过，平台已自动重启并恢复连接；'
          + '断开期间正在执行的任务可能需要重新发起。', 10000);
      }
      if (cid !== currentCid.value) return;
      const msgs = normalizeMessages(data);
      loadedMessages = msgs.slice();
      hasMoreHistory.value = msgs.length >= AICHAT_PAGE_SIZE;
      reconcile(loadedMessages);
      replayTools(loadedMessages);
      scrollIfNearBottom();
      bindScroll(box);
    } catch (err) {
      if (cid !== currentCid.value) return;
      if (!(err instanceof ApiError)) return;
      const status = errStatus(err);
      renderMessagesError(status, errPayload(err));
      if (status >= 500) void checkCodexHealth();
    }
  }

  async function reloadLatest(): Promise<void> {
    const cid = currentCid.value;
    const box = messagesBox;
    if (!cid || !box) return;
    try {
      const data = await getSessionMessages(cid, { limit: AICHAT_PAGE_SIZE, workspaceAgentId: workspaceAgentId.value });
      if (cid !== currentCid.value) return;
      const latest = normalizeMessages(data);
      const latestIds = new Set(latest.map(messageId));
      const firstLatestIdx = loadedMessages.findIndex((m) => latestIds.has(messageId(m)));
      const olderKept = firstLatestIdx > 0 ? loadedMessages.slice(0, firstLatestIdx) : [];
      loadedMessages = olderKept.concat(latest);
      reconcile(loadedMessages);
      replayTools(loadedMessages);
      scrollIfNearBottom();
      bindScroll(box);
    } catch (err) {
      if (err instanceof ApiError && errStatus(err) >= 500) void checkCodexHealth();
    }
  }

  async function loadOlderMessages(): Promise<void> {
    const box = messagesBox;
    const cid = currentCid.value;
    if (!box || !cid || loadingHistory.value || !hasMoreHistory.value) return;
    const firstMid = loadedMessages.length ? messageId(loadedMessages[0]) : '';
    if (!firstMid) {
      hasMoreHistory.value = false;
      return;
    }
    loadingHistory.value = true;
    historyMarkerText.value = '正在加载更早的消息…';
    const anchorEl = box.querySelector('.rt-msg');
    const anchorOffset = anchorEl ? anchorEl.getBoundingClientRect().top - box.getBoundingClientRect().top : 0;
    try {
      const data = await getSessionMessages(cid, {
        limit: AICHAT_PAGE_SIZE,
        before: firstMid,
        workspaceAgentId: workspaceAgentId.value,
      });
      if (cid !== currentCid.value) return;
      const older = normalizeMessages(data);
      if (!older.length) {
        hasMoreHistory.value = false;
        historyMarkerText.value = '没有更早的消息了';
        return;
      }
      hasMoreHistory.value = older.length >= AICHAT_PAGE_SIZE;
      const seen = new Set(loadedMessages.map(messageId));
      const prepend = older.filter((m) => {
        const mid = messageId(m);
        return !!mid && !seen.has(mid);
      });
      loadedMessages = prepend.concat(loadedMessages);
      reconcile(loadedMessages);
      replayTools(loadedMessages);
      historyMarkerText.value = null;
      const prependBubbles = prepend.filter((m) => messageText(m)).length;
      const newAnchor = box.querySelectorAll('.rt-msg')[prependBubbles];
      if (newAnchor) {
        const newOffset = newAnchor.getBoundingClientRect().top - box.getBoundingClientRect().top;
        box.scrollTop += newOffset - anchorOffset;
      }
    } catch {
      historyMarkerText.value = '加载更早的消息失败，向上滚动重试';
    } finally {
      loadingHistory.value = false;
    }
  }

  function reconcile(rawMsgs: AiSessionMessage[]): void {
    const wanted = rawMsgs
      .map((m) => ({
        mid: messageId(m),
        role: messageRole(m) === 'user' ? 'user' as const : 'assistant' as const,
        text: messageText(m),
      }))
      .filter((x) => !!x.text);

    if (!wanted.length) {
      messages.value = [];
      boxError.value = null;
      placeholder.value = '暂无消息';
      return;
    }
    placeholder.value = '';
    boxError.value = null;
    historyMarkerText.value = null;
    const existingByMid = new Map(messages.value.map((m) => [m.mid, m]));
    const next: RuntimeMessage[] = [];
    let mdChanged = false;
    for (const w of wanted) {
      let msg = existingByMid.get(w.mid);
      existingByMid.delete(w.mid);
      if (!msg) msg = newMessage(w.mid, w.role);
      const streamed = msg.role === 'assistant' ? msg.text : '';
      msg.role = w.role;
      msg.pending = false;
      if (w.role === 'user') {
        msg.text = w.text;
        msg.shown = w.text;
        msg.md = false;
        msg.phase = '';
        next.push(msg);
        continue;
      }
      if (streamed.length > w.text.length && streamed.startsWith(w.text)) {
        // 已流出的文本比快照更长：保留流式文本，等下一帧
        msg.phase = 'done';
        mdChanged = true;
      } else if (streamed && w.text.startsWith(streamed) && w.text.length > streamed.length && generating.value) {
        // 快照比屏幕上多：补进目标文本，让逐字循环追上去
        msg.text = w.text;
        startTypewriter();
        mdChanged = true;
      } else if (msg.text !== w.text || !msg.md) {
        msg.text = w.text;
        msg.shown = w.text;
        msg.md = true;
        mdChanged = true;
      }
      if (!generating.value) {
        msg.phase = 'done';
        msg.pending = false;
        msg.text = w.text;
        msg.shown = w.text;
        msg.md = true;
      } else if (!msg.phase) {
        msg.phase = 'streaming';
      }
      next.push(msg);
    }
    messages.value = next;
    if (mdChanged) enhanceBodies();
  }

  function replayTools(rawMsgs: AiSessionMessage[]): void {
    for (const m of rawMsgs) {
      const mid = messageId(m);
      if (!mid) continue;
      if (!messages.value.some((x) => x.mid === mid)) continue;
      for (const part of toolPartsOf(m)) applyToolPart(part);
    }
  }

  // ===== 会话选择 / 发送 =====

  async function selectSession(cid: string): Promise<void> {
    if (window.PlatformProduct?.current()) closeEvents();
    setGenerating(false); // 切换会话即复位上一会话的生成态
    setCurrentCid(cid);
    messages.value = [];
    boxError.value = null;
    placeholder.value = '正在加载会话…';
    historyMarkerText.value = null;
    followBottom = true;
    if (messagesBox) {
      bindScroll(messagesBox);
      messagesBox.scrollTop = 0;
    }
    void loadMessages();
    connectEvents();
  }

  async function send(): Promise<void> {
    const text = draft.value.trim();
    if (!text) return;
    const cid = currentCid.value;
    if (!cid) {
      window.alert('请先选择或新建一个会话');
      return;
    }
    if (generating.value) return; // 生成中不允许再次发送，避免与在途生成冲突
    draft.value = '';
    resetDraftHeight();
    if (messagesBox) {
      bindScroll(messagesBox);
      followBottom = true;
    }
    placeholder.value = '';
    boxError.value = null;
    const local = newMessage(`local-${Date.now()}`, 'user');
    local.text = text;
    local.shown = text;
    messages.value = [...messages.value, local];
    scrollIfNearBottom();
    connectEvents();
    setGenerating(true);
    thinking.value = true;
    const wsBody = workspaceAgentId.value
      ? { workspace_agent_id: Number(workspaceAgentId.value), parts: [{ type: 'text', text }], agent: 'Default' }
      : { parts: [{ type: 'text', text }], agent: 'Default' };
    try {
      const data = await postSessionPrompt(cid, wsBody);
      if (data.codex_recovered) {
        showCodexBanner('warn', '刚才执行机的 codex 连接断开过，平台已自动重启并重试本次发送；'
          + '中断前正在执行的任务可能需要重新发起。', 10000);
      }
    } catch (err) {
      thinking.value = false;
      setGenerating(false);
      messages.value = messages.value.filter((m) => m.mid !== local.mid); // 回滚乐观消息（按 mid 比较，messages 元素是响应式代理）
      if (!draft.value) draft.value = text; // 恢复用户输入
      if (err instanceof ApiError) {
        const payload = errPayload(err);
        if (payload.code === 'THREAD_BUSY') {
          showCodexBanner('warn', '这条会话正在执行上一轮，消息没有发出去。等它跑完再发；'
            + '现在发会把正在执行的那轮打断。若需要中断，请到 shenma.sangfor.com.cn 处理。', 10000);
          return;
        }
        window.alert(`发送失败: ${err.message}`);
      } else {
        window.alert(`发送异常: ${errText(err)}`);
      }
    }
  }

  function highlightSession(cid: string): void {
    void nextTick(() => {
      const el = document.querySelector(`#aichat-session-list [data-cid="${cssEscape(String(cid))}"]`) as HTMLElement | null;
      if (!el) return;
      el.scrollIntoView({ block: 'nearest' });
      el.classList.remove('is-arrived');
      void el.offsetWidth;
      el.classList.add('is-arrived');
    });
  }

  async function applyPending(pending: PendingJump): Promise<void> {
    const source = pending.source || null;
    const token = `${pending.threadId || ''}|${(pending.text || '').length}|${pending.anomalyId || ''}|${source || ''}`;
    if (pendingToken === token) return;
    pendingToken = token;
    draft.value = pending.text || '';
    resetDraftHeight();
    pendingThread = source ? null : (pending.threadId || null);
    try {
      if (source) {
        const wantTitle = source === 'sc' ? SPECIAL_CHECK_SESSION_TITLE : EXPERIENCE_SESSION_TITLE;
        if (bootLoad) await bootLoad;
        else await loadSessions();
        if (!sessions.value.length && !workspaceAgentId.value) {
          window.alert('当前没有已就绪的工作区，无法列出会话。\n'
            + '修改提示词已放在输入框，初始化工作区后可直接发送。');
          return;
        }
        const hit = sessions.value.find((s) => String(s.title || '') === wantTitle);
        const hitCid = hit ? sessionCid(hit) : '';
        if (hitCid) {
          await selectSession(hitCid);
          highlightSession(hitCid);
          return;
        }
        const created = await newSession({ title: wantTitle });
        if (!created) {
          window.alert('新建会话失败，修改提示词已留在输入框，可手动新建后直接发送。');
        }
        return;
      }
      if (pending.threadId) {
        if (bootLoad) await bootLoad;
        else await loadSessions();
        if (!sessions.value.length && !workspaceAgentId.value) {
          window.alert('当前没有已就绪的工作区，无法列出会话。\n'
            + '审核提示词已放在输入框，初始化工作区后可直接发送。');
          return;
        }
        const hit = sessions.value.some((s) => sessionCid(s) === pending.threadId);
        if (hit) {
          await selectSession(pending.threadId);
          highlightSession(pending.threadId);
          return;
        }
        const msg = `找不到会话 ${pending.threadId}。\n\n`
          + '可能它已不在当前工作区、或已被平台清理。\n'
          + '将新建一个空会话：AI 看不到原始排查过程，只能依据提示词里带的'
          + '诊断摘要、证据链和环境信息回答。\n\n'
          + '提示词已填在输入框，新建后不会自动发送。是否现在新建？';
        if (!window.confirm(msg)) {
          window.showToast?.('已保留提示词，可在左侧手动新建会话后发送', 'info');
          return;
        }
        const created = await newSession();
        if (!created) {
          window.alert('新建会话失败，提示词已留在输入框，可手动新建后直接发送。');
        }
        return;
      }
      const msg = '本次审核没有可复用的原会话（这条检查不是平台下发的）。\n\n'
        + '将新建一个空会话：AI 看不到原始排查过程，只能依据提示词里的'
        + '诊断摘要、证据链和环境信息回答。\n\n'
        + '提示词已填在输入框，新建后不会自动发送。是否现在新建？';
      if (!window.confirm(msg)) {
        window.showToast?.('已保留提示词，可在左侧手动新建会话后发送', 'info');
        return;
      }
      const created = await newSession();
      if (!created) {
        window.alert('新建会话失败，提示词已留在输入框，可手动新建后直接发送。');
      }
    } catch (err) {
      window.alert(`打开审核会话失败: ${errText(err)}`);
    } finally {
      pendingThread = null;
    }
  }

  // ===== 侧栏宽度拖拽 =====

  function setLayoutBox(el: HTMLElement | null): void {
    layoutBox = el;
  }

  function setSidebarWidth(width: number): void {
    sidebarWidth.value = Math.round(width);
  }

  function clampSidebarWidth(width: number): number {
    const rect = layoutBox?.getBoundingClientRect();
    const max = Math.max(RT_SIDEBAR_MIN, Math.floor((rect?.width || 1000) * 0.6));
    return Math.min(max, Math.max(RT_SIDEBAR_MIN, width));
  }

  function currentSidebarWidth(): number {
    if (sidebarWidth.value > 0) return sidebarWidth.value;
    const sidebar = layoutBox?.querySelector('.rt-sidebar');
    const measured = sidebar?.getBoundingClientRect().width || 0;
    return measured > 0 ? measured : 240;
  }

  function onResizerPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    event.preventDefault();
    const startX = event.clientX;
    const startW = currentSidebarWidth();
    document.body.classList.add('rt-resizing');
    const onMove = (ev: PointerEvent): void => {
      setSidebarWidth(clampSidebarWidth(startW + (ev.clientX - startX)));
    };
    const onUp = (): void => {
      document.body.classList.remove('rt-resizing');
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      dragCleanup = null;
      const w = currentSidebarWidth();
      if (w) rememberSidebarWidth(w);
    };
    dragCleanup = () => {
      document.body.classList.remove('rt-resizing');
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  }

  function onResizerDblClick(): void {
    sidebarWidth.value = 0;
    try {
      localStorage.removeItem(RT_SIDEBAR_W_KEY);
    } catch {
      /* ignore */
    }
  }

  function onResizerKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = clampSidebarWidth(currentSidebarWidth() + (event.key === 'ArrowRight' ? 16 : -16));
    setSidebarWidth(next);
    rememberSidebarWidth(next);
  }

  // ===== 生命周期 =====

  const layoutStyle = computed<Record<string, string>>((): Record<string, string> => {
    const width = sidebarWidth.value;
    if (width <= 0) return {};
    return { '--rt-sidebar-w': `${width}px` };
  });

  function initRuntimePane(): void {
    destroyed = false;
    if (!stopThemeWatch) stopThemeWatch = watchMermaidTheme();
    if (!sidebarWidth.value) {
      const saved = readSavedSidebarWidth();
      if (saved) sidebarWidth.value = saved;
    }
    if (!runtimeInitialized) {
      runtimeInitialized = true;
      bootLoad = loadRuntime().then(loadWorkspaces).then(loadSessions);
    }
  }

  function destroyRuntimePane(): void {
    destroyed = true;
    closeEvents();
    if (typeRaf) {
      cancelAnimationFrame(typeRaf);
      typeRaf = null;
    }
    stopCodexWatch();
    if (codexBannerTimer) {
      clearTimeout(codexBannerTimer);
      codexBannerTimer = null;
    }
    if (dragCleanup) {
      dragCleanup();
      dragCleanup = null;
    }
    setGenerating(false);
  }

  function dispose(): void {
    destroyRuntimePane();
    stopThemeWatch?.();
    stopThemeWatch = null;
  }

  return {
    // 工作区/运行时
    workspaces,
    workspaceAgentId,
    workspaceOptions,
    runtimeInfo,
    runtimeStatus,
    streamState,
    codexBanner,
    loadRuntime,
    loadWorkspaces,
    openInShenma,
    switchWorkspace,
    initRuntimePane,
    destroyRuntimePane,
    dispose,
    // 会话列表
    sessions,
    sessionsDirectory,
    listLoading,
    listError,
    currentCid,
    query,
    groups,
    hasSessions,
    noSearchMatch,
    batchMode,
    batchSelected,
    batchCount,
    batchAllChecked,
    batchAllIndeterminate,
    batchDeleting,
    listTotal,
    rowInfo,
    toggleChildren,
    toggleBatchMode,
    togglePick,
    toggleSelectAll,
    searchSessions,
    clearSessionSearch,
    loadSessions,
    refreshSessions,
    refreshSessionTitles,
    newSession,
    selectSession,
    deleteSession,
    batchDelete,
    // 消息
    messages,
    placeholder,
    boxError,
    generating,
    thinking,
    hasMoreHistory,
    loadingHistory,
    historyMarker,
    draft,
    send,
    applyPending,
    highlightSession,
    setMessagesBox,
    setDraftBox,
    resetDraftHeight,
    onDraftInput,
    // 工具卡片
    toggleToolsGroup,
    toolsHeadText,
    toggleToolCmd,
    toggleToolOut,
    closeAllToolDetails,
    formatDur,
    // 侧栏宽度
    sidebarWidth,
    layoutStyle,
    setLayoutBox,
    onResizerPointerDown,
    onResizerDblClick,
    onResizerKeydown,
    // 模型辅助（模板用）
    sessionCid,
    sessionTitle,
    sessionActiveAt,
    sessionMatchesQuery,
    parentIdOf,
    childLabel,
    escapeHtml,
    runtimeMarkdown,
  };
}

export type RuntimeChatState = ReturnType<typeof useRuntimeChat>;
