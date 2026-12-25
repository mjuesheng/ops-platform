/**
 * 工作区 Agent 组合式函数测试。
 * 覆盖原 settings_debug_panel / scope_tags_guard / credential_display 中的行为口径：
 * 调试面板状态持久化与纠正、拉取/恢复后清勾选、使用场景未知产品名确认、
 * 环境变量需求与绑定保存、重新注入确认、自动更新弹窗数据与保存校验。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  listWorkspaceAgents: vi.fn(),
  listCredentials: vi.fn(),
  listWorkspaceAgentUsers: vi.fn(),
  createWorkspaceAgent: vi.fn(),
  updateWorkspaceAgent: vi.fn(),
  deleteWorkspaceAgent: vi.fn(),
  checkWorkspaceSkill: vi.fn(),
  addWorkspaceSkill: vi.fn(),
  removeWorkspaceSkill: vi.fn(),
  patchWorkspaceSkill: vi.fn(),
  getWorkspaceSkillStatus: vi.fn(),
  getWorkspaceSkillsDebug: vi.fn(),
  installWorkspaceDebug: vi.fn(),
  restoreWorkspaceDebug: vi.fn(),
  saveScopeTags: vi.fn(),
  getAutoUpdate: vi.fn(),
  saveAutoUpdate: vi.fn(),
  saveEnvBindings: vi.fn(),
  getKnowledgeStatus: vi.fn(),
  injectKnowledgeToken: vi.fn(),
  initWorkspaceRuntime: vi.fn(),
  checkAgentBaseline: vi.fn(),
  refreshWorkspaceTools: vi.fn(),
  restartAgentOnHost: vi.fn(),
  repairAgentHost: vi.fn(),
  workspaceSkillSyncStreamUrl: vi.fn(() => '/api/workspace-agents/1/sync-skills/stream'),
}));
vi.mock('../../api/settings', () => api);

import { useWorkspaceAgents } from './useWorkspaceAgents';
import { WA_DEBUG_UI_KEY } from './settingsModel';
import type { WorkspaceAgent } from '../../api/settings';

const toastMock = vi.fn();
const confirmMock = vi.fn(() => true);
const alertMock = vi.fn();
const promptMock = vi.fn<() => string | null>(() => '');

const baseAgent: WorkspaceAgent = {
  id: 1,
  name: 'dfx_env_ops',
  work_path: '/config/data/ops',
  is_builtin: false,
  owner_id: '1001',
  created_by: '1001',
  ready: false,
  skills: ['env-ops'],
  items: [{ slug: 'env-ops', type: 'skill', tags: ['hci'] }],
  required_env_vars: [
    { env_var: 'GITLAB_TOKEN', description: '经验库 token https://git.sangfor.com' },
    { env_var: 'USER_EMAIL', source: 'platform', platform: 'employee_email', type: 'codex_env' },
  ],
  my_runtime: {
    cloud_ip: '10.0.0.1',
    scope_tags: ['hci'],
    env_bindings: [],
  },
};

function makeState(): ReturnType<typeof useWorkspaceAgents> {
  return useWorkspaceAgents({
    openGitLabTab: vi.fn(),
    getCscCredentials: () => ({ cloudIp: '10.0.0.1', cloudPassword: 'pwd' }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  window.showToast = toastMock;
  window.confirm = confirmMock as unknown as typeof window.confirm;
  window.alert = alertMock;
  window.prompt = promptMock as unknown as typeof window.prompt;
  window.currentUser = { userid: '1001', name: 'tester' };
  window.PlatformProduct = {
    current: () => 'hci',
    catalog: vi.fn(async () => ({
      json: async () => ({ items: [{ code: 'HCI' }, { code: 'SCP' }, { code: 'ACG' }] }),
    })),
  } as unknown as typeof window.PlatformProduct;
  api.listWorkspaceAgents.mockResolvedValue({ workspace_agents: [baseAgent] });
  api.listCredentials.mockResolvedValue({ credentials: [] });
  api.getWorkspaceSkillStatus.mockResolvedValue({ success: true, ready: false, reason: 'NOT_INITIALIZED' });
  api.getWorkspaceSkillsDebug.mockResolvedValue({ success: true, state: {}, results: {}, candidates: [], items: [] });
  api.getKnowledgeStatus.mockResolvedValue({ knowledge_inject: { code: 'NO_REQUIREMENT', entries: [], injected: false } });
  api.saveScopeTags.mockResolvedValue({ success: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('列表加载', () => {
  it('加载后强制刷新凭据、查询技能状态/调试面板/知识注入状态', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    expect(state.agents.value).toHaveLength(1);
    expect(api.listCredentials).toHaveBeenCalledTimes(1);
    expect(api.getWorkspaceSkillStatus).toHaveBeenCalledWith(1, ['hci']);
    expect(api.getWorkspaceSkillsDebug).toHaveBeenCalledWith(1, { tags: ['hci'] });
    expect(api.getKnowledgeStatus).toHaveBeenCalledWith(1);
  });

  it('列表加载失败显示失败标记', async () => {
    api.listWorkspaceAgents.mockRejectedValue(new Error('网络错误'));
    const state = makeState();
    await state.load();
    expect(state.loadFailed.value).toBe(true);
  });
});

describe('调试面板持久化与纠正', () => {
  it('勾选后展开并写入 wa_debug_ui，同时查询调试状态', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    await state.debugToggle(1, true);
    expect(state.debugOf(1).checked).toBe(true);
    expect(state.debugOf(1).open).toBe(true);
    expect(JSON.parse(localStorage.getItem(WA_DEBUG_UI_KEY) || '{}').open).toBe(true);
    expect(api.getWorkspaceSkillsDebug).toHaveBeenLastCalledWith(1, { branch: undefined, tags: ['hci'] });
  });

  it('打开页面时以执行机真实状态纠正：空闲就收起并清 open', async () => {
    localStorage.setItem(WA_DEBUG_UI_KEY, JSON.stringify({ open: true, branch: 'dev' }));
    const state = makeState();
    await state.load();
    await flushPromises();
    expect(state.debugOf(1).open).toBe(false);
    expect(state.debugOf(1).checked).toBe(false);
    expect(JSON.parse(localStorage.getItem(WA_DEBUG_UI_KEY) || '{}').open).toBe(false);
  });

  it('有调试中的技能时保持展开并显示调试列表', async () => {
    localStorage.setItem(WA_DEBUG_UI_KEY, JSON.stringify({ open: true, branch: 'dev' }));
    api.getWorkspaceSkillsDebug.mockResolvedValue({
      success: true,
      state: { 'env-ops': { branch: 'dev', commit: 'abc123' } },
      results: {},
      candidates: [],
      items: [],
    });
    const state = makeState();
    await state.load();
    await flushPromises();
    expect(state.debugOf(1).open).toBe(true);
    expect(state.debugOf(1).checked).toBe(true);
    expect(state.debugOf(1).state).toBe('调试中：env-ops（dev@abc123）');
  });

  it('空闲时 collapseWhenIdle 才收起', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    state.debugOf(1).open = true;
    state.debugOf(1).checked = true;
    await state.debugRefresh(1);
    expect(state.debugOf(1).open).toBe(true);
    await state.debugRefresh(1, { collapseWhenIdle: true });
    expect(state.debugOf(1).open).toBe(false);
  });

  it('拉取成功后清掉已处理技能行的勾选，失败行保留勾选', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    api.getWorkspaceSkillsDebug.mockResolvedValue({
      success: true,
      state: {},
      results: [
        { slug: 'a', exists: true, commit: 'c1' },
        { slug: 'b', exists: true, commit: 'c2' },
      ],
      candidates: ['a', 'b'],
      items: [],
    });
    state.debugOf(1).branch = 'dev';
    await state.debugCheck(1);
    for (const c of state.debugOf(1).candidates) c.checked = true;
    api.getWorkspaceSkillsDebug.mockResolvedValue({
      success: true,
      state: { b: { branch: 'dev', commit: 'c2' } },
      results: [
        { slug: 'a', exists: true, commit: 'c1' },
        { slug: 'b', exists: true, commit: 'c2' },
      ],
      candidates: ['a', 'b'],
      items: [],
    });
    api.installWorkspaceDebug.mockResolvedValue({
      success: false,
      message: '部分失败',
      result: { installed: [{ slug: 'a', commit: 'c1' }], failures: [{ slug: 'b', detail: '分支不存在' }] },
    });
    await state.debugInstall(1);
    expect(state.debugOf(1).step).toContain('部分失败');
    const cands = state.debugOf(1).candidates;
    expect(cands.find((c) => c.slug === 'a')?.checked).toBe(false);
    expect(cands.find((c) => c.slug === 'b')?.checked).toBe(true);
  });

  it('恢复成功后清掉被恢复技能的勾选；未勾选则恢复全部调试中能力', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    api.getWorkspaceSkillsDebug.mockResolvedValue({
      success: true,
      state: { a: { branch: 'dev', commit: 'c1' }, b: { branch: 'dev', commit: 'c2' } },
      results: [
        { slug: 'a', exists: true, commit: 'c1' },
        { slug: 'b', exists: true, commit: 'c2' },
      ],
      candidates: ['a', 'b'],
      items: [],
    });
    api.restoreWorkspaceDebug.mockResolvedValue({ success: true, result: { removed: ['a'] } });
    state.debugOf(1).branch = 'dev';
    await state.debugCheck(1);
    for (const c of state.debugOf(1).candidates) c.checked = true;
    api.getWorkspaceSkillsDebug.mockResolvedValue({ success: true, state: {}, results: {}, candidates: [], items: [] });
    await state.debugRestore(1);
    expect(api.restoreWorkspaceDebug).toHaveBeenCalledWith(1, ['a', 'b']);
    expect(state.debugOf(1).candidates.find((c) => c.slug === 'a')?.checked).toBe(false);
    expect(state.debugOf(1).step).toBe('✓ 已恢复：a');
  });

  it('自动更新开启时不能拉取调试分支，提示并打开自动更新弹窗', async () => {
    api.getAutoUpdate.mockResolvedValue({
      success: true,
      auto_update: { enabled: true, interval_hours: 6 },
      limits: {},
      debug: { checked: true, active: false },
      resolved_items: [],
    });
    const state = makeState();
    await state.load();
    await flushPromises();
    state.debugNeedsAutoOff(1);
    expect(toastMock).toHaveBeenCalledWith('自动更新已开启，不能拉取调试分支；关掉自动更新后再拉取', 'warning');
    await flushPromises();
    expect(state.autoDialog.open).toBe(true);
  });
});

describe('能力使用场景（标签）', () => {
  it('模板里已删除的旧标签也要显示出来，便于取消选择', async () => {
    const state = makeState();
    const agent: WorkspaceAgent = {
      ...baseAgent,
      my_runtime: { ...baseAgent.my_runtime, scope_tags: ['hci', 'legacy-tag'] },
    };
    api.listWorkspaceAgents.mockResolvedValue({ workspace_agents: [agent] });
    await state.load();
    expect(state.scopeChipsOf(state.agents.value[0])).toEqual(['hci', 'legacy-tag']);
  });

  it('未知产品名需要确认；取消则不保存，确认后 PATCH tags', async () => {
    promptMock.mockReturnValue('scg,自定义');
    confirmMock.mockReturnValue(false);
    const state = makeState();
    await state.load();
    await state.editSkillTags(1, 'env-ops', ['hci']);
    expect(confirmMock).toHaveBeenCalledWith(expect.stringContaining('这些不是平台产品：scg'));
    expect(api.patchWorkspaceSkill).not.toHaveBeenCalled();

    confirmMock.mockReturnValue(true);
    await state.editSkillTags(1, 'env-ops', ['hci']);
    expect(api.patchWorkspaceSkill).toHaveBeenCalledWith(1, 'env-ops', { tags: ['scg', '自定义'] });
  });
});

describe('环境变量需求与绑定', () => {
  it('变量名不合法在前端就挡住', async () => {
    const state = makeState();
    await state.load();
    state.editRows[1] = [{ env_var: '1BAD', description: '', type: 'codex_env' }];
    await state.saveRequirements(1);
    expect(toastMock).toHaveBeenCalledWith('环境变量名不合法: "1BAD"（只能是字母数字下划线，不能以数字开头）', 'error');
    expect(api.updateWorkspaceAgent).not.toHaveBeenCalled();
  });

  it('保存变量需求只提交 required_env_vars（过滤空行、保留声明字段）', async () => {
    api.updateWorkspaceAgent.mockResolvedValue({ success: true });
    const state = makeState();
    await state.load();
    state.editRows[1] = [
      { env_var: 'OPS_TOKEN', description: '经验库 token', type: 'file', path: '/root/token' },
      { env_var: '', description: '', type: 'codex_env' },
    ];
    await state.saveRequirements(1);
    expect(api.updateWorkspaceAgent).toHaveBeenCalledWith(1, {
      required_env_vars: [{ env_var: 'OPS_TOKEN', description: '经验库 token', type: 'file', path: '/root/token' }],
    });
    expect(toastMock).toHaveBeenCalledWith('变量需求已保存。使用者需各自为这些变量选凭据', 'success');
  });

  it('保存凭据选择只提交已选的变量；全空时提示错误', async () => {
    const state = makeState();
    await state.load();
    await state.saveBindings(1);
    expect(toastMock).toHaveBeenCalledWith('还没有为任何变量选择凭据', 'error');
    expect(api.saveEnvBindings).not.toHaveBeenCalled();

    api.saveEnvBindings.mockResolvedValue({ success: true });
    state.setBindingKey(baseAgent, 'GITLAB_TOKEN', 'gitlab|https://git.sangfor.com|default');
    await state.saveBindings(1);
    expect(api.saveEnvBindings).toHaveBeenCalledWith(1, {
      bindings: [{ env_var: 'GITLAB_TOKEN', provider: 'gitlab', host: 'https://git.sangfor.com', label: 'default' }],
    });
    expect(toastMock).toHaveBeenCalledWith(
      '已保存 1 项凭据选择，点「重新注入」后生效',
      'success',
    );
  });

  it('重新注入会重启 codex，必须先确认', async () => {
    confirmMock.mockReturnValue(false);
    const state = makeState();
    await state.load();
    await state.injectKnowledge(1);
    expect(confirmMock).toHaveBeenCalledWith('重新注入会重启执行机上的 codex，正在进行的会话会被中断。继续？');
    expect(api.injectKnowledgeToken).not.toHaveBeenCalled();

    confirmMock.mockReturnValue(true);
    api.injectKnowledgeToken.mockResolvedValue({
      knowledge_inject: { injected: true, restarted: true },
    });
    await state.injectKnowledge(1);
    expect(toastMock).toHaveBeenCalledWith('已注入并重启 codex，新会话即可用', 'success');
  });
});

describe('自动更新弹窗', () => {
  it('读取配置填充弹窗；间隔非正整数时拦截保存', async () => {
    api.getAutoUpdate.mockResolvedValue({
      success: true,
      auto_update: { enabled: true, interval_hours: 6, last_status: 'ok', last_at: '2026-12-01 10:00:00' },
      limits: { min_interval_hours: 1, max_interval_hours: 168, default_interval_hours: 12 },
      debug: { checked: true, active: false, branches: {} },
      resolved_items: [{ slug: 'env-ops' }],
    });
    const state = makeState();
    await state.openAutoUpdate(1);
    expect(state.autoDialog.enabled).toBe(true);
    expect(state.autoDialog.interval).toBe('6');
    expect(state.autoDialog.scopeText).toBe('全部能力');
    expect(state.autoDialog.resolvedText).toBe('env-ops');

    state.autoDialog.interval = '1.5';
    await state.saveAutoUpdateDialog();
    expect(toastMock).toHaveBeenCalledWith('间隔必须是整数小时', 'error');
    expect(api.saveAutoUpdate).not.toHaveBeenCalled();
  });

  it('保存成功关闭弹窗并提示开启/关闭', async () => {
    api.getAutoUpdate.mockResolvedValue({
      success: true,
      auto_update: { enabled: false, interval_hours: 12 },
      limits: {},
      debug: { checked: true, active: false },
      resolved_items: [],
    });
    api.saveAutoUpdate.mockResolvedValue({ success: true });
    const state = makeState();
    await state.openAutoUpdate(1);
    state.autoDialog.enabled = true;
    state.autoDialog.interval = '8';
    await state.saveAutoUpdateDialog();
    expect(api.saveAutoUpdate).toHaveBeenCalledWith(1, { enabled: true, interval_hours: 8 });
    expect(state.autoDialog.open).toBe(false);
    expect(toastMock).toHaveBeenCalledWith('已开启自动更新（每 8 小时）', 'success');
  });

  it('调试模式进行中且未开启自动更新时锁定开关', async () => {
    api.getAutoUpdate.mockResolvedValue({
      success: true,
      auto_update: { enabled: false },
      limits: {},
      debug: { checked: true, active: true, branches: { 'env-ops': { branch: 'dev' } } },
      resolved_items: [],
    });
    const state = makeState();
    await state.openAutoUpdate(1);
    expect(state.autoDialog.debugActive).toBe(true);
    expect(state.autoDialog.enableLocked).toBe(true);
    expect(state.autoDialog.branchText).toBe('env-ops@dev');
  });
});

describe('析构后的异步结果不写回', () => {
  it('列表请求返回前 dispose：不写入 agents，也不再加载凭据与状态', async () => {
    let resolveAgents: (value: { workspace_agents: WorkspaceAgent[] }) => void = () => {};
    api.listWorkspaceAgents.mockImplementation(
      () => new Promise<{ workspace_agents: WorkspaceAgent[] }>((resolve) => { resolveAgents = resolve; }),
    );
    const state = makeState();
    const loading = state.load();
    state.dispose();
    resolveAgents({ workspace_agents: [baseAgent] });
    await loading;
    await flushPromises();
    expect(state.agents.value).toHaveLength(0);
    expect(api.listCredentials).not.toHaveBeenCalled();
    expect(api.getWorkspaceSkillStatus).not.toHaveBeenCalled();
  });

  it('凭据请求返回前 dispose：凭据不写回且不发起技能/知识查询', async () => {
    let resolveCred: (value: { credentials: unknown[] }) => void = () => {};
    api.listCredentials.mockImplementation(
      () => new Promise<{ credentials: unknown[] }>((resolve) => { resolveCred = resolve; }),
    );
    const state = makeState();
    const loading = state.load();
    await flushPromises();
    expect(api.listCredentials).toHaveBeenCalledTimes(1);
    state.dispose();
    resolveCred({ credentials: [] });
    await loading;
    await flushPromises();
    expect(state.credentials.value).toBeNull();
    expect(api.getWorkspaceSkillStatus).not.toHaveBeenCalled();
    expect(api.getKnowledgeStatus).not.toHaveBeenCalled();
  });

  it('调试面板状态返回前 dispose：不写回 localStorage', async () => {
    let resolveDebug: (value: unknown) => void = () => {};
    api.getWorkspaceSkillsDebug.mockImplementation(
      () => new Promise<unknown>((resolve) => { resolveDebug = resolve; }),
    );
    const state = makeState();
    await state.load();
    expect(api.getWorkspaceSkillsDebug).toHaveBeenCalledTimes(1);
    state.dispose();
    resolveDebug({
      success: true,
      state: { 'env-ops': { branch: 'dev', commit: 'abc' } },
      results: {},
      candidates: [],
      items: [],
    });
    await flushPromises();
    expect(localStorage.getItem(WA_DEBUG_UI_KEY)).toBeNull();
  });
});


describe('竞态：旧响应不覆盖新请求', () => {
  function deferred<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
  }

  it('refreshSkillStatus 旧响应迟到不覆盖新状态', async () => {
    const first = deferred<{ success: boolean; error?: string }>();
    const second = { success: true, ready: true, expected: 1, items: [{ slug: 'new-skill', state: 'missing' }] };
    const state = makeState();
    await state.load();
    api.getWorkspaceSkillStatus.mockClear();
    api.getWorkspaceSkillStatus
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(second);
    const p1 = state.refreshSkillStatus(1);
    const p2 = state.refreshSkillStatus(1);
    await p2;
    first.resolve({ success: false, error: 'old-error' });
    await p1;
    await flushPromises();
    expect(state.skillStatusOf(1).text).toContain('未安装');
    expect(state.skillStatusOf(1).text).not.toContain('old-error');
  });

  it('refreshDebug 旧响应迟到不覆盖新调试状态', async () => {
    const first = deferred<unknown>();
    const fresh = { success: true, state: { 'new-skill': { branch: 'b2', commit: 'c2' } }, results: {}, candidates: [], items: [] };
    const state = makeState();
    await state.load();
    api.getWorkspaceSkillsDebug.mockClear();
    api.getWorkspaceSkillsDebug
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(fresh);
    const p1 = state.debugRefresh(1);
    const p2 = state.debugRefresh(1);
    await p2;
    first.resolve({ success: false, error: 'old-error' });
    await p1;
    await flushPromises();
    expect(state.debugOf(1).state).not.toContain('old-error');
  });

  it('openAutoUpdate 旧响应迟到不覆盖新弹窗数据', async () => {
    const first = deferred<unknown>();
    const fresh = {
      success: true,
      auto_update: { enabled: true, interval_hours: 5 },
      limits: {},
      debug: {},
      resolved_items: [],
    };
    api.getAutoUpdate
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(fresh);
    const state = makeState();
    const p1 = state.openAutoUpdate(1);
    const p2 = state.openAutoUpdate(2);
    await p2;
    first.resolve({
      success: true,
      auto_update: { enabled: false, interval_hours: 99 },
      limits: {},
      debug: {},
      resolved_items: [],
    });
    await p1;
    expect(state.autoDialog.agentId).toBe(2);
    expect(state.autoDialog.interval).toBe('5');
    expect(state.autoDialog.loading).toBe(false);
  });

  it('closeAutoUpdate 后旧响应不重新打开弹窗', async () => {
    const first = deferred<unknown>();
    api.getAutoUpdate.mockImplementationOnce(() => first.promise);
    const state = makeState();
    const pending = state.openAutoUpdate(1);
    state.closeAutoUpdate();
    first.resolve({
      success: true,
      auto_update: { enabled: true, interval_hours: 12 },
      limits: {},
      debug: {},
      resolved_items: [],
    });
    await pending;
    expect(state.autoDialog.open).toBe(false);
    expect(state.autoDialog.loading).toBe(false);
  });

  it('loadKnowledge 旧响应迟到不覆盖新判定', async () => {
    const first = deferred<unknown>();
    const fresh = { knowledge_inject: { code: 'NO_REQUIREMENT', entries: [], injected: false } };
    const state = makeState();
    await state.load();
    api.getKnowledgeStatus.mockClear();
    api.getKnowledgeStatus
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(fresh);
    const p1 = state.loadKnowledge(1);
    const p2 = state.loadKnowledge(1);
    await p2;
    first.resolve({ knowledge_inject: { code: 'DUPLICATE_BLOCK', message: 'old-error' } });
    await p1;
    await flushPromises();
    expect(state.knowledgeVerdictOf(1).text).not.toContain('配置损坏');
    expect(state.knowledgeVerdictOf(1).text).not.toContain('old-error');
  });
});

describe('低危缺陷回归', () => {
  it('D226 同步完成后的隐藏定时器在 dispose 时清理', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    const instances: FakeES[] = [];
    class FakeES {
      listeners: Record<string, (ev: unknown) => void> = {};
      close = vi.fn();
      constructor() { instances.push(this); }
      addEventListener(name: string, fn: (ev: unknown) => void): void { this.listeners[name] = fn; }
    }
    const g = globalThis as unknown as { EventSource?: unknown };
    const prevES = g.EventSource;
    g.EventSource = FakeES;
    vi.useFakeTimers();
    try {
      state.syncSkills(1);
      expect(instances).toHaveLength(1);
      instances[0].listeners.done({
        data: JSON.stringify({ ok: true, result: { changed: ['env-ops'] } }),
      });
      expect(state.syncStateOf(1).visible).toBe(true);
      state.dispose();
      vi.advanceTimersByTime(1300);
      expect(state.syncStateOf(1).visible).toBe(true);
    } finally {
      g.EventSource = prevES;
      vi.useRealTimers();
    }
  });

  it('D228 场景标签保存失败回滚本地 scopeCache', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    api.saveScopeTags.mockRejectedValueOnce(new Error('网络错误'));
    await state.toggleScopeTag(1, 'scp');
    expect(state.scopeTagsOf(1)).toEqual(['hci']);
    expect(toastMock).toHaveBeenCalledWith('场景选择未保存：网络错误', 'warning');
    api.saveScopeTags.mockResolvedValueOnce({ success: true });
    await state.toggleScopeTag(1, 'scp');
    expect(state.scopeTagsOf(1)).toEqual(['hci', 'scp']);
  });

  it('D229 产品目录加载失败不缓存空结果，下次可重试', async () => {
    promptMock.mockReturnValue('scg');
    confirmMock.mockReturnValue(false);
    api.patchWorkspaceSkill.mockResolvedValue({ success: true });
    const catalog = vi.fn()
      .mockRejectedValueOnce(new Error('网络错误'))
      .mockResolvedValue({ json: async () => ({ items: [{ code: 'HCI' }] }) });
    window.PlatformProduct = {
      current: () => 'hci',
      catalog,
    } as unknown as typeof window.PlatformProduct;
    const state = makeState();
    await state.load();
    await state.editSkillTags(1, 'env-ops', ['hci']);
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(confirmMock).not.toHaveBeenCalled();
    await state.editSkillTags(1, 'env-ops', ['hci']);
    expect(catalog).toHaveBeenCalledTimes(2);
    expect(confirmMock).toHaveBeenCalledWith(expect.stringContaining('这些不是平台产品：scg'));
  });

  it('D230 重新加载不清掉未保存的环境变量编辑与技能输入', async () => {
    const state = makeState();
    await state.load();
    state.editRows[1] = [{ env_var: 'OPS_TOKEN', description: '未保存', type: 'codex_env' }];
    state.setSkillInput(1, 'new-skill');
    await state.load();
    expect(state.editRows[1]).toEqual([{ env_var: 'OPS_TOKEN', description: '未保存', type: 'codex_env' }]);
    expect(state.skillInputValue(1)).toBe('new-skill');
  });

  it('D233 保存中修改 enabled/interval 时提交与提示仍按提交时的值', async () => {
    let resolveSave: (value: unknown) => void = () => {};
    api.saveAutoUpdate.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSave = resolve; }),
    );
    api.getAutoUpdate.mockResolvedValue({
      success: true,
      auto_update: { enabled: false, interval_hours: 12 },
      limits: {},
      debug: {},
      resolved_items: [],
    });
    const state = makeState();
    await state.openAutoUpdate(1);
    const saving = state.saveAutoUpdateDialog();
    expect(state.autoDialog.saving).toBe(true);
    state.autoDialog.enabled = true;
    state.autoDialog.interval = '24';
    resolveSave({ success: true });
    await saving;
    expect(api.saveAutoUpdate).toHaveBeenCalledWith(1, { enabled: false, interval_hours: 12 });
    expect(toastMock).toHaveBeenCalledWith('已关闭自动更新', 'success');
  });

  it('D234 调试检查进行中时不重复发起检查，结束后释放 busy', async () => {
    const state = makeState();
    await state.load();
    await flushPromises();
    api.getWorkspaceSkillsDebug.mockClear();
    const dbg = state.debugOf(1);
    dbg.branch = 'dev';
    dbg.busy = true;
    await state.debugCheck(1);
    expect(api.getWorkspaceSkillsDebug).not.toHaveBeenCalled();
    dbg.busy = false;
    await state.debugCheck(1);
    expect(api.getWorkspaceSkillsDebug).toHaveBeenCalledWith(1, { branch: 'dev', tags: ['hci'] });
    expect(dbg.busy).toBe(false);
  });

  it('D235 用户信息晚到时 me 随 dfx-user 事件更新', async () => {
    window.currentUser = null;
    const state = makeState();
    expect(state.me.value).toBeNull();
    window.currentUser = { userid: '2002', name: 'late' };
    window.dispatchEvent(new CustomEvent('dfx-user', { detail: 'late' }));
    expect(state.me.value).toBe('2002');
    state.dispose();
  });
});
