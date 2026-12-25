/**
 * useRuntimeChat（CSC-Codex 运行时会话）：
 *  - 维护跳转按固定标题定位会话、新建会话标题传递；
 *  - 批量操作、父子联动、折叠展开、搜索过滤；
 *  - 左栏宽度拖拽与保存 / 恢复默认。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiSessionRecord } from '../../api/aiAssistant';
import { ApiError } from '../../api/client';
import {
  AICHAT_CODEX_POLL_MS,
  EXPERIENCE_SESSION_TITLE,
  RT_SIDEBAR_W_KEY,
  SPECIAL_CHECK_SESSION_TITLE,
} from './aiAssistantModel';

const api = vi.hoisted(() => ({
  listAiSessions: vi.fn(),
  createAiSession: vi.fn(),
  getSessionMessages: vi.fn(),
  getCodexStatus: vi.fn(),
  listAiWorkspaces: vi.fn(),
  getAiRuntimeRows: vi.fn(),
  postSessionPrompt: vi.fn(),
  deleteAiSession: vi.fn(),
  batchDeleteAiSessions: vi.fn(),
}));

vi.mock('../../api/aiAssistant', () => api);

import { useRuntimeChat, type RuntimeChatState } from './useRuntimeChat';

const PARENT: AiSessionRecord = { id: 'p1', title: '198.51.100.12 巡检', state: 'stopped' };
const CHILD: AiSessionRecord = {
  id: 'c1',
  parentID: 'p1',
  title: '【子 Session 1】请分析稳定性问题，输出报告',
  state: 'stopped',
};
const CHILD2: AiSessionRecord = { id: 'c2', parentID: 'p1', title: '【子 Session 2】复核', state: 'stopped' };
const LONE: AiSessionRecord = { id: 'p2', title: '另一个主会话', state: 'stopped' };

const alertMock = vi.fn();
const confirmMock = vi.fn(() => true);
const toastMock = vi.fn();

let runtime: RuntimeChatState | null = null;

function createRuntime(): RuntimeChatState {
  runtime = useRuntimeChat();
  return runtime;
}

function mockSessionApi(sessions: AiSessionRecord[] = []): void {
  api.listAiSessions.mockResolvedValue({ sessions });
  api.getSessionMessages.mockResolvedValue([]);
  api.getCodexStatus.mockResolvedValue({ alive: true });
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  window.alert = alertMock;
  window.confirm = confirmMock;
  window.showToast = toastMock;
  vi.stubGlobal('EventSource', undefined);
  mockSessionApi([]);
  api.getAiRuntimeRows.mockResolvedValue({ runtimes: [] });
  api.listAiWorkspaces.mockResolvedValue({ workspaces: [] });
  api.createAiSession.mockResolvedValue({ id: 'cid-new' });
});

afterEach(() => {
  runtime?.dispose();
  runtime = null;
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('维护跳转 · applyPending 按名称定位会话', () => {
  function pending(over: { source?: 'el' | 'sc' | null; threadId?: string | null; text?: string }) {
    return {
      threadId: over.threadId ?? null,
      text: over.text ?? 'x',
      anomalyId: null,
      label: '',
      source: over.source ?? null,
    };
  }

  it('经验跳转命中同名会话：直接选中，不新建', async () => {
    mockSessionApi([
      { id: 'cid-scan-9', title: '巡检会话 9' },
      { id: 'cid-el-1', title: EXPERIENCE_SESSION_TITLE },
    ]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.applyPending(pending({ source: 'el' }));
    expect(r.currentCid.value).toBe('cid-el-1');
    expect(api.createAiSession).not.toHaveBeenCalled();
    expect(r.draft.value).toBe('x');
  });

  it('名称必须完全一致：只有副本时新建「运维经验修改」', async () => {
    const created: Record<string, unknown>[] = [];
    api.createAiSession.mockImplementation(async (_ws: string, body: Record<string, unknown>) => {
      created.push(body);
      return { id: 'cid-new' };
    });
    mockSessionApi([{ id: 'cid-copy', title: `${EXPERIENCE_SESSION_TITLE}-副本` }]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.applyPending(pending({ source: 'el' }));
    expect(created).toEqual([{ title: EXPERIENCE_SESSION_TITLE }]);
    expect(r.currentCid.value).toBe('cid-new');
  });

  it('专项检查跳转命中「专项检查修改」，与经验会话互不串', async () => {
    mockSessionApi([
      { id: 'cid-el-1', title: EXPERIENCE_SESSION_TITLE },
      { id: 'cid-sc-1', title: SPECIAL_CHECK_SESSION_TITLE },
    ]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.applyPending(pending({ source: 'sc' }));
    expect(r.currentCid.value).toBe('cid-sc-1');
    expect(api.createAiSession).not.toHaveBeenCalled();
  });

  it('旧链接即使带 thread 也按名称定位，不落到 thread 指向的巡检会话', async () => {
    mockSessionApi([
      { id: 'cid-scan-9', title: '巡检会话 9' },
      { id: 'cid-el-1', title: EXPERIENCE_SESSION_TITLE },
    ]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.applyPending(pending({ source: 'el', threadId: 'cid-scan-9' }));
    expect(r.currentCid.value).toBe('cid-el-1');
  });

  it('没有就绪工作区：提示并保留提示词，不新建', async () => {
    mockSessionApi([]);
    const r = createRuntime();
    await r.applyPending(pending({ source: 'sc' }));
    expect(alertMock).toHaveBeenCalledTimes(1);
    expect(api.createAiSession).not.toHaveBeenCalled();
    expect(r.draft.value).toBe('x');
    expect(r.currentCid.value).toBeNull();
  });

  it('非维护跳转仍按 thread 复用（审核场景不受影响）', async () => {
    mockSessionApi([{ id: 'cid-audit', title: '审核' }]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.applyPending(pending({ threadId: 'cid-audit', text: 'r' }));
    expect(r.currentCid.value).toBe('cid-audit');
    expect(api.createAiSession).not.toHaveBeenCalled();
  });
});

describe('维护跳转 · newSession 固定标题', () => {
  it('显式 title → body.title 原样传给后端', async () => {
    mockSessionApi([]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.newSession({ title: '运维经验修改' });
    expect(api.createAiSession).toHaveBeenCalledWith('6', { title: '运维经验修改' });
  });

  it('普通新建（无 opts）→ 不传 title，仍用设备默认名', async () => {
    mockSessionApi([]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.newSession();
    expect(api.createAiSession).toHaveBeenCalledWith('6', {});
  });
});

describe('勾选框只在批量操作时出现（状态层）', () => {
  it('默认不在批量态：行不可选、批量条隐藏条件成立', () => {
    const r = createRuntime();
    r.sessions.value = [PARENT];
    r.workspaceAgentId.value = '6';
    expect(r.batchMode.value).toBe(false);
    expect(r.rowInfo(PARENT, 0, 0, false).selectable).toBe(false);
    expect(r.batchCount.value).toBe(0);
  });

  it('进入批量态：行可勾选；退出批量清空选中', () => {
    const r = createRuntime();
    r.sessions.value = [PARENT];
    r.workspaceAgentId.value = '6';
    r.toggleBatchMode();
    expect(r.batchMode.value).toBe(true);
    expect(r.rowInfo(PARENT, 0, 0, false).selectable).toBe(true);
    r.togglePick('p1', true);
    expect(r.batchCount.value).toBe(1);
    r.toggleBatchMode(false);
    expect(r.batchMode.value).toBe(false);
    expect(r.batchCount.value).toBe(0);
    expect(r.batchAllChecked.value).toBe(false);
  });
});

describe('父会话与子会话联动', () => {
  function batchRuntime(sessions: AiSessionRecord[]): RuntimeChatState {
    const r = createRuntime();
    r.sessions.value = sessions;
    r.workspaceAgentId.value = '6';
    r.toggleBatchMode();
    return r;
  }

  it('勾父会话 → 子会话全部勾上并锁定', () => {
    const r = batchRuntime([PARENT, CHILD, CHILD2, LONE]);
    r.togglePick('p1', true);
    expect([...r.batchSelected.value].sort()).toEqual(['c1', 'c2', 'p1']);
    expect(r.batchCount.value).toBe(3);
    const child = r.rowInfo(CHILD, 1, 0, false);
    expect(child.checked).toBe(true);
    expect(child.locked).toBe(true);
    const child2 = r.rowInfo(CHILD2, 1, 0, false);
    expect(child2.checked).toBe(true);
    expect(child2.locked).toBe(true);
  });

  it('父已勾选时，子会话不能单独取消', () => {
    const r = batchRuntime([PARENT, CHILD]);
    r.togglePick('p1', true);
    r.togglePick('c1', false);
    expect(r.batchSelected.value.has('c1')).toBe(true);
    expect(r.batchSelected.value.has('p1')).toBe(true);
  });

  it('取消父会话 → 子会话一起放开', () => {
    const r = batchRuntime([PARENT, CHILD, CHILD2]);
    r.togglePick('p1', true);
    r.togglePick('p1', false);
    expect(r.batchSelected.value.size).toBe(0);
    expect(r.batchCount.value).toBe(0);
    expect(r.batchAllChecked.value).toBe(false);
  });

  it('父会话没勾时，子会话可以单独勾选/取消', () => {
    const r = batchRuntime([PARENT, CHILD]);
    r.togglePick('c1', true);
    expect([...r.batchSelected.value]).toEqual(['c1']);
    expect(r.batchSelected.value.has('p1')).toBe(false);
    expect(r.batchCount.value).toBe(1);
    r.togglePick('c1', false);
    expect(r.batchSelected.value.size).toBe(0);
  });

  it('列表刷新后新出现的子会话自动跟父会话一起选中', async () => {
    const r = batchRuntime([PARENT, CHILD]);
    r.togglePick('p1', true);
    mockSessionApi([PARENT, CHILD, CHILD2]);
    await r.loadSessions();
    expect([...r.batchSelected.value].sort()).toEqual(['c1', 'c2', 'p1']);
    expect(r.batchCount.value).toBe(3);
  });

  it('全选按数据选，收起的子会话也算进去', () => {
    const r = batchRuntime([PARENT, CHILD, CHILD2, LONE]);
    r.toggleSelectAll(true);
    expect([...r.batchSelected.value].sort()).toEqual(['c1', 'c2', 'p1', 'p2']);
    expect(r.batchCount.value).toBe(4);
    expect(r.batchAllChecked.value).toBe(true);
  });

  it('取消全选 → 计数归零、删除按钮回到禁用', () => {
    const r = batchRuntime([PARENT, CHILD, LONE]);
    r.toggleSelectAll(true);
    r.toggleSelectAll(false);
    expect(r.batchSelected.value.size).toBe(0);
    expect(r.batchCount.value).toBe(0);
    expect(r.batchAllChecked.value).toBe(false);
  });

  it('只勾部分时全选框为半选', () => {
    const r = batchRuntime([PARENT, LONE]);
    r.togglePick('p1', true);
    expect(r.batchAllChecked.value).toBe(false);
    expect(r.batchAllIndeterminate.value).toBe(true);
  });

  it('列表清空后计数归零，不留"已选 N 项"的假象', async () => {
    const r = batchRuntime([]);
    r.batchSelected.value.add('ghost');
    mockSessionApi([]);
    await r.loadSessions();
    expect(r.batchSelected.value.size).toBe(0);
    expect(r.batchCount.value).toBe(0);
  });
});

describe('默认收起与展开', () => {
  it('有子会话时默认收起，展开后子行信息可读，再点一次收起', () => {
    const r = createRuntime();
    r.sessions.value = [PARENT, CHILD];
    r.workspaceAgentId.value = '6';
    expect(r.groups.value[0].expanded).toBe(false);
    r.toggleChildren('p1');
    expect(r.groups.value[0].expanded).toBe(true);
    const childInfo = r.rowInfo(CHILD, 1, 0, false);
    expect(childInfo.isChild).toBe(true);
    expect(childInfo.title).toContain('请分析稳定性问题');
    r.toggleChildren('p1');
    expect(r.groups.value[0].expanded).toBe(false);
  });

  it('正在看的子会话所在组强制展开，否则选中的那条会看不见', () => {
    const r = createRuntime();
    r.sessions.value = [PARENT, CHILD];
    r.workspaceAgentId.value = '6';
    r.currentCid.value = 'c1';
    expect(r.groups.value[0].expanded).toBe(true);
    const info = r.rowInfo(CHILD, 1, 0, false);
    expect(info.active).toBe(true);
  });
});

describe('会话搜索', () => {
  function searchRuntime(sessions: AiSessionRecord[]): RuntimeChatState {
    const r = createRuntime();
    r.sessions.value = sessions;
    r.workspaceAgentId.value = '6';
    return r;
  }

  it('清空搜索（Esc / 按钮）恢复全部会话', () => {
    const r = searchRuntime([PARENT, CHILD, LONE]);
    r.searchSessions('另一个');
    expect(r.groups.value.map((g) => g.session.id)).toEqual(['p2']);
    r.clearSessionSearch();
    expect(r.query.value).toBe('');
    expect(r.groups.value.length).toBe(2);
  });

  it('按标题过滤：只留命中的会话', () => {
    const r = searchRuntime([PARENT, CHILD, LONE]);
    r.searchSessions('另一个');
    expect(r.groups.value.map((g) => g.session.id)).toEqual(['p2']);
    expect(r.noSearchMatch.value).toBe(false);
  });

  it('按会话 ID / 目录过滤', () => {
    const r = searchRuntime([
      { ...PARENT, directory: '/root/ops-a' },
      { ...LONE, directory: '/root/ops-b' },
    ]);
    r.searchSessions('ops-b');
    expect(r.groups.value.map((g) => g.session.id)).toEqual(['p2']);
    r.searchSessions('p1');
    expect(r.groups.value.map((g) => g.session.id)).toEqual(['p1']);
  });

  it('父会话命中：整组保留，子会话照常显示', () => {
    const r = searchRuntime([PARENT, CHILD, LONE]);
    r.searchSessions('巡检');
    expect(r.groups.value).toHaveLength(1);
    expect(r.groups.value[0].children.map((c) => c.id)).toEqual(['c1']);
  });

  it('只有子会话命中：父会话保留并强制展开，只留命中的子会话', () => {
    const r = searchRuntime([PARENT, CHILD, CHILD2, LONE]);
    r.searchSessions('复核');
    expect(r.groups.value).toHaveLength(1);
    expect(r.groups.value[0].session.id).toBe('p1');
    expect(r.groups.value[0].children.map((c) => c.id)).toEqual(['c2']);
    expect(r.groups.value[0].expanded).toBe(true);
  });

  it('无匹配时给空状态提示条件', () => {
    const r = searchRuntime([PARENT, LONE]);
    r.searchSessions('zzz');
    expect(r.groups.value).toHaveLength(0);
    expect(r.noSearchMatch.value).toBe(true);
  });

  it('全选只选当前搜索命中的会话', () => {
    const r = searchRuntime([PARENT, CHILD, LONE]);
    r.toggleBatchMode();
    r.searchSessions('另一个');
    r.toggleSelectAll(true);
    expect([...r.batchSelected.value].sort()).toEqual(['p2']);
    r.searchSessions('');
    r.toggleSelectAll(true);
    expect([...r.batchSelected.value].sort()).toEqual(['c1', 'p1', 'p2']);
  });
});

describe('左栏宽度拖拽', () => {
  function makeLayout(width = 1000, sidebarWidth = 240): { layout: HTMLDivElement; sidebar: HTMLDivElement } {
    const layout = document.createElement('div');
    layout.className = 'rt-layout';
    const sidebar = document.createElement('div');
    sidebar.className = 'rt-sidebar';
    layout.appendChild(sidebar);
    document.body.appendChild(layout);
    layout.getBoundingClientRect = () => ({
      x: 0, y: 0, top: 0, left: 0, bottom: 500, right: width, width, height: 500, toJSON: () => ({}),
    });
    sidebar.getBoundingClientRect = () => ({
      x: 0, y: 0, top: 0, left: 0, bottom: 500, right: sidebarWidth, width: sidebarWidth, height: 500, toJSON: () => ({}),
    });
    return { layout, sidebar };
  }

  function drag(r: RuntimeChatState, layout: HTMLDivElement): void {
    r.setLayoutBox(layout);
    r.onResizerPointerDown({
      button: 0,
      clientX: 500,
      preventDefault: vi.fn(),
    } as unknown as PointerEvent);
  }

  function moveTo(x: number): void {
    document.dispatchEvent(new MouseEvent('pointermove', { clientX: x }));
  }

  function up(): void {
    document.dispatchEvent(new MouseEvent('pointerup'));
  }

  function widthOf(r: RuntimeChatState): string | undefined {
    return r.layoutStyle.value['--rt-sidebar-w'];
  }

  it('初始化时套用上次保存的宽度', async () => {
    localStorage.setItem(RT_SIDEBAR_W_KEY, '320');
    const r = createRuntime();
    r.initRuntimePane();
    await flush();
    expect(r.sidebarWidth.value).toBe(320);
    expect(widthOf(r)).toBe('320px');
  });

  it('没存过就用默认（不写变量，交给 CSS 的 240px）', async () => {
    const r = createRuntime();
    r.initRuntimePane();
    await flush();
    expect(r.sidebarWidth.value).toBe(0);
    expect(r.layoutStyle.value).toEqual({});
  });

  it('拖动按位移计算，松手后存下来，并移除全局监听', () => {
    const r = createRuntime();
    const { layout } = makeLayout();
    drag(r, layout);
    moveTo(600);
    expect(widthOf(r)).toBe('340px');
    up();
    expect(localStorage.getItem(RT_SIDEBAR_W_KEY)).toBe('340');
    expect(document.body.classList.contains('rt-resizing')).toBe(false);
    moveTo(900);
    expect(widthOf(r)).toBe('340px');
  });

  it('上限是布局宽度的 60%', () => {
    const r = createRuntime();
    const { layout } = makeLayout();
    drag(r, layout);
    moveTo(5000);
    expect(widthOf(r)).toBe('600px');
    up();
  });

  it('下限 200px', () => {
    const r = createRuntime();
    const { layout } = makeLayout();
    drag(r, layout);
    moveTo(-2000);
    expect(widthOf(r)).toBe('200px');
    up();
  });

  it('双击恢复默认并清掉存储', async () => {
    localStorage.setItem(RT_SIDEBAR_W_KEY, '360');
    const r = createRuntime();
    r.initRuntimePane();
    await flush();
    expect(widthOf(r)).toBe('360px');
    r.onResizerDblClick();
    expect(r.sidebarWidth.value).toBe(0);
    expect(r.layoutStyle.value).toEqual({});
    expect(localStorage.getItem(RT_SIDEBAR_W_KEY)).toBeNull();
  });

  it('方向键微调 ±16px 并保存', async () => {
    localStorage.setItem(RT_SIDEBAR_W_KEY, '240');
    const r = createRuntime();
    r.initRuntimePane();
    await flush();
    r.onResizerKeydown({ key: 'ArrowRight', preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(widthOf(r)).toBe('256px');
    expect(localStorage.getItem(RT_SIDEBAR_W_KEY)).toBe('256');
    r.onResizerKeydown({ key: 'ArrowLeft', preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(widthOf(r)).toBe('240px');
  });

  it('非左键不触发拖拽', () => {
    const r = createRuntime();
    const { layout } = makeLayout();
    r.setLayoutBox(layout);
    r.onResizerPointerDown({ button: 2, clientX: 500, preventDefault: vi.fn() } as unknown as PointerEvent);
    moveTo(700);
    expect(widthOf(r)).toBeUndefined();
  });

  it('重复初始化不会重复加载运行时数据', async () => {
    const r = createRuntime();
    r.initRuntimePane();
    r.initRuntimePane();
    await flush();
    expect(api.getAiRuntimeRows).toHaveBeenCalledTimes(1);
  });
});

describe('删除会话 · 当前工作区参数透传', () => {
  it('单个删除带 workspace_agent_id，删当前会话后清空并刷新列表', async () => {
    // 删除后服务端列表不再包含该会话：当前会话应保持空，不被 loadSessions 自动回选。
    mockSessionApi([]);
    api.deleteAiSession.mockResolvedValue({});
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.currentCid.value = 'p1';
    await r.deleteSession('p1');
    expect(api.deleteAiSession).toHaveBeenCalledWith('p1', '6');
    expect(api.listAiSessions).toHaveBeenLastCalledWith('6');
    expect(r.currentCid.value).toBeNull();
  });

  it('删除非当前会话不清空当前会话，但仍按工作区传参', async () => {
    mockSessionApi([PARENT, { ...PARENT, id: 'p2', title: '另一个会话' }]);
    api.deleteAiSession.mockResolvedValue({});
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.currentCid.value = 'p1';
    await r.deleteSession('p2');
    expect(api.deleteAiSession).toHaveBeenCalledWith('p2', '6');
    expect(r.currentCid.value).toBe('p1');
  });
});


class FakeEventSource {
  static CLOSED = 2;
  static instances: FakeEventSource[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: MessageEvent<string>) => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
}

describe('切换/删除会话复位生成态', () => {
  it('切换会话复位 generating 与 thinking', async () => {
    mockSessionApi([PARENT, LONE]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.generating.value = true;
    r.thinking.value = true;
    await r.selectSession('p1');
    expect(r.currentCid.value).toBe('p1');
    expect(r.generating.value).toBe(false);
    expect(r.thinking.value).toBe(false);
  });

  it('删除当前会话复位 generating 与 thinking', async () => {
    mockSessionApi([]);
    api.deleteAiSession.mockResolvedValue({});
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.currentCid.value = 'p1';
    r.generating.value = true;
    r.thinking.value = true;
    await r.deleteSession('p1');
    expect(r.currentCid.value).toBeNull();
    expect(r.generating.value).toBe(false);
    expect(r.thinking.value).toBe(false);
  });
});

describe('删除当前会话关闭事件流并丢弃过期事件', () => {
  it('删除当前会话后关闭 EventSource，残留 SSE 帧不再写入消息/生成态', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    mockSessionApi([PARENT]);
    api.deleteAiSession.mockResolvedValue({});
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.selectSession('p1');
    expect(FakeEventSource.instances).toHaveLength(1);
    const es = FakeEventSource.instances[0];
    mockSessionApi([]);
    await r.deleteSession('p1');
    expect(es.closed).toBe(true);
    expect(r.currentCid.value).toBeNull();
    es.onmessage?.({ data: JSON.stringify({
      type: 'message.updated',
      properties: { sessionID: 'p1', info: { id: 'm-ghost', role: 'assistant', time: { completed: 1 } } },
    }) } as MessageEvent<string>);
    es.onmessage?.({ data: JSON.stringify({
      type: 'session.status',
      properties: { sessionID: 'p1', status: { type: 'busy' } },
    }) } as MessageEvent<string>);
    expect(r.messages.value).toEqual([]);
    expect(r.generating.value).toBe(false);
  });

  it('批量删除包含当前会话时同样关闭事件流并复位生成态', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    mockSessionApi([PARENT]);
    api.batchDeleteAiSessions.mockResolvedValue({ deleted: ['p1'], failed: [] });
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    await r.selectSession('p1');
    const es = FakeEventSource.instances[0];
    r.generating.value = true;
    r.thinking.value = true;
    r.toggleBatchMode();
    r.togglePick('p1', true);
    mockSessionApi([]);
    await r.batchDelete();
    expect(es.closed).toBe(true);
    expect(r.currentCid.value).toBeNull();
    expect(r.generating.value).toBe(false);
    expect(r.thinking.value).toBe(false);
  });
});

describe('send · 失败回滚与发送互斥', () => {
  function existingMessage() {
    return {
      key: 99, mid: 'm0', role: 'user' as const, text: '旧消息', shown: '旧消息',
      md: false, phase: '' as const, pending: false, tools: [], toolsOpen: false,
    };
  }

  it('409 THREAD_BUSY：回滚乐观消息并恢复输入，复位生成态', async () => {
    mockSessionApi([]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.currentCid.value = 'p1';
    r.messages.value = [existingMessage()];
    api.postSessionPrompt.mockRejectedValue(new ApiError('会话正忙', 409, { code: 'THREAD_BUSY' }));
    r.draft.value = '新消息';
    await r.send();
    expect(api.postSessionPrompt).toHaveBeenCalledWith('p1', {
      workspace_agent_id: 6,
      parts: [{ type: 'text', text: '新消息' }],
      agent: 'Default',
    });
    expect(r.messages.value.map((m) => m.text)).toEqual(['旧消息']);
    expect(r.draft.value).toBe('新消息');
    expect(r.generating.value).toBe(false);
    expect(r.thinking.value).toBe(false);
    expect(r.codexBanner.value.visible).toBe(true);
    expect(r.codexBanner.value.kind).toBe('warn');
  });

  it('发送异常（非业务错误）同样回滚乐观消息并恢复草稿', async () => {
    mockSessionApi([]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.currentCid.value = 'p1';
    r.messages.value = [];
    api.postSessionPrompt.mockRejectedValue(new Error('boom'));
    r.draft.value = '你好';
    await r.send();
    expect(r.messages.value).toEqual([]);
    expect(r.draft.value).toBe('你好');
    expect(alertMock).toHaveBeenCalledWith('发送异常: boom');
    expect(r.generating.value).toBe(false);
  });

  it('生成中再次发送直接忽略，不调用接口也不清空输入', async () => {
    mockSessionApi([]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.currentCid.value = 'p1';
    r.generating.value = true;
    r.draft.value = '打断消息';
    await r.send();
    expect(api.postSessionPrompt).not.toHaveBeenCalled();
    expect(r.draft.value).toBe('打断消息');
    expect(r.messages.value).toEqual([]);
  });
});

describe('会话列表加载 · 过期响应与工作区校验', () => {
  it('切换工作区后旧工作区的列表响应被丢弃', async () => {
    let resolveA: ((value: unknown) => void) | undefined;
    api.listAiSessions.mockImplementation((ws: string) => {
      if (ws === 'A') {
        return new Promise((resolve) => { resolveA = resolve; });
      }
      return Promise.resolve({ sessions: [{ id: 'b1', title: 'B 的会话', state: 'stopped' }] });
    });
    const r = createRuntime();
    r.workspaceAgentId.value = 'A';
    const pendingA = r.loadSessions();
    await r.switchWorkspace('B');
    expect(r.sessions.value.map((s) => s.id)).toEqual(['b1']);
    resolveA?.({ sessions: [{ id: 'a1', title: 'A 的会话', state: 'stopped' }] });
    await pendingA;
    expect(r.sessions.value.map((s) => s.id)).toEqual(['b1']);
    expect(r.currentCid.value).toBe('b1');
  });

  it('旧的标题刷新响应不覆盖新的会话列表', async () => {
    let resolveRefresh: ((value: unknown) => void) | undefined;
    mockSessionApi([{ id: 'p1', title: '新标题', state: 'stopped' }]);
    api.listAiSessions.mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve; }));
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    const pendingRefresh = r.refreshSessionTitles();
    await r.loadSessions();
    expect(r.sessions.value.map((s) => s.title)).toEqual(['新标题']);
    resolveRefresh?.({ sessions: [{ id: 'p1', title: '旧标题', state: 'stopped' }] });
    await pendingRefresh;
    expect(r.sessions.value.map((s) => s.title)).toEqual(['新标题']);
  });

  it('刷新失败不影响已有列表；加载失败清空列表', async () => {
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.sessions.value = [PARENT];
    api.listAiSessions.mockRejectedValueOnce(new Error('network'));
    await r.refreshSessionTitles();
    expect(r.sessions.value.map((s) => s.id)).toEqual(['p1']);
    api.listAiSessions.mockRejectedValueOnce(new Error('network'));
    await r.loadSessions();
    expect(r.sessions.value).toEqual([]);
    expect(r.listLoading.value).toBe(false);
    expect(r.listError.value).toContain('加载失败');
  });
});

describe('外部链接打开方式', () => {
  it('openInShenma 打开新窗口时带 noopener,noreferrer', () => {
    const openSpy = vi.fn();
    vi.stubGlobal('open', openSpy);
    const r = createRuntime();
    r.runtimeInfo.value = { session_url: 'https://shenma.example/session/1' } as unknown as typeof r.runtimeInfo.value;
    r.openInShenma();
    expect(openSpy).toHaveBeenCalledWith('https://shenma.example/session/1', '_blank', 'noopener,noreferrer');
  });
});

describe('Codex 恢复轮询 · 销毁后不再调度', () => {
  it('销毁时尚未返回的健康检查不再注册恢复轮询', async () => {
    let resolveStatus: ((value: unknown) => void) | undefined;
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    api.getCodexStatus.mockImplementationOnce(() => new Promise((resolve) => { resolveStatus = resolve; }));
    await r.loadSessions();
    expect(resolveStatus).toBeDefined();
    r.dispose();
    resolveStatus?.({ recovering: true });
    await flush();
    expect(r.codexBanner.value.visible).toBe(false);
  });

  it('销毁后在途的轮询响应不再刷新列表或重建横幅定时器', async () => {
    vi.useFakeTimers();
    try {
      const r = createRuntime();
      r.workspaceAgentId.value = '6';
      api.getCodexStatus.mockResolvedValueOnce({ recovering: true });
      await r.loadSessions();
      await Promise.resolve();
      await Promise.resolve();
      expect(r.codexBanner.value.visible).toBe(true);
      let resolvePoll: ((value: unknown) => void) | undefined;
      api.getCodexStatus.mockImplementationOnce(() => new Promise((resolve) => { resolvePoll = resolve; }));
      await vi.advanceTimersByTimeAsync(AICHAT_CODEX_POLL_MS);
      expect(resolvePoll).toBeDefined();
      r.dispose();
      api.listAiSessions.mockClear();
      resolvePoll?.({ alive: true });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(api.listAiSessions).not.toHaveBeenCalled();
      expect(r.codexBanner.value.kind).not.toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('SSE 过期回调不污染新会话状态', () => {
  it('旧会话 message.updated 的异步刷新完成时不复位新会话生成态', async () => {
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    mockSessionApi([PARENT, LONE]);
    const r = createRuntime();
    r.workspaceAgentId.value = '6';
    r.setMessagesBox(document.createElement('div'));
    await r.selectSession('p1');
    const es = FakeEventSource.instances[0];
    let resolveReload: ((value: unknown) => void) | undefined;
    api.getSessionMessages.mockImplementationOnce(() => new Promise((resolve) => { resolveReload = resolve; }));
    es.onmessage?.({ data: JSON.stringify({
      type: 'message.updated',
      properties: { sessionID: 'p1', info: { id: 'm1', role: 'assistant', time: { completed: 1 } } },
    }) } as MessageEvent<string>);
    expect(resolveReload).toBeDefined();
    await r.selectSession('p2');
    await flush();
    r.generating.value = true;
    resolveReload?.([]);
    await flush();
    await flush();
    expect(r.currentCid.value).toBe('p2');
    expect(r.generating.value).toBe(true);
  });
});
