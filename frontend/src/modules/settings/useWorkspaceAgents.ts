/**
 * 工作区 Agent（公共模板 + 我的执行机）的状态与行为。
 * 原实现：Web_UI/pages/settings.js 的 loadWorkspaceAgents / refreshWorkspaceSkillStatus /
 * syncWorkspaceSkills / waDebugPanelHtml / waOpenAutoUpdateDialog / knowledgeInjectBlock 等。
 * 职责：列表加载、凭据下拉数据、技能增删改、场景标签、调试模式、自动更新弹窗、环境变量需求与绑定、
 * 知识注入状态、初始化/检查/修复/删除、SSE 能力同步。页面只做展示与事件转发。
 */
import { computed, reactive, ref, shallowRef } from 'vue';
import { apiJson } from '../../api/client';
import {
  addWorkspaceSkill,
  checkAgentBaseline,
  checkWorkspaceSkill,
  createWorkspaceAgent,
  deleteWorkspaceAgent,
  getAutoUpdate,
  getKnowledgeStatus,
  getWorkspaceSkillStatus,
  getWorkspaceSkillsDebug,
  initWorkspaceRuntime,
  injectKnowledgeToken,
  installWorkspaceDebug,
  listCredentials,
  listWorkspaceAgentUsers,
  listWorkspaceAgents,
  patchWorkspaceSkill,
  refreshWorkspaceTools,
  removeWorkspaceSkill,
  repairAgentHost,
  restartAgentOnHost,
  restoreWorkspaceDebug,
  saveAutoUpdate,
  saveEnvBindings,
  saveScopeTags,
  updateWorkspaceAgent,
  workspaceSkillSyncStreamUrl,
  type CredentialRow,
  type KnowledgeStatusResponse,
  type SkillDebugResponse,
  type WorkspaceAgent,
  type WorkspaceAgentUser,
  type WorkspaceRuntime,
  type WorkspaceSkillItem,
} from '../../api/settings';
import {
  autoStatusInfo,
  autoUpdateSummary,
  buildEnvBindings,
  countBoundEnv,
  credentialOptionKey,
  envTypeTarget,
  invalidEnvVar,
  knowledgeSourceView,
  knowledgeStateView,
  knowledgeVerdictView,
  normalizeEnvRows,
  normalizeScopeTags,
  readDebugUi,
  repairStepLabel,
  splitTagsText,
  unknownProductTags,
  workspaceEnvRequirement,
  workspaceItemList,
  workspaceScopeChips,
  writeDebugUi,
  type EnvRequirement,
  type InjectEntry,
  type KnowledgeCellView,
  type KnowledgeInjectStatus,
} from './settingsModel';
import { errorText } from './settingsFeedback';
import { useSettingsFeedback } from './useSettingsFeedback';

export interface DebugCandidateView {
  slug: string;
  plugin: boolean;
  exists: boolean;
  checked: boolean;
  status: string;
  statusTone: string;
  badge: string;
}

export interface DebugView {
  open: boolean;
  checked: boolean;
  branch: string;
  listMessage: string;
  listTone: string;
  candidates: DebugCandidateView[];
  step: string;
  stepTone: string;
  state: string;
  stateTone: string;
  busy: boolean;
}

export interface SkillStatusItemView {
  slug: string;
  state: string;
  text: string;
}

export interface SkillStatusView {
  text: string;
  tone: string;
  items: SkillStatusItemView[];
  note: string;
  noteTone: string;
}

export interface KnowledgeView {
  sources: Record<string, KnowledgeCellView>;
  states: Record<string, KnowledgeCellView>;
  verdict: KnowledgeCellView;
  note: string;
  noteTone: string;
  types: Record<string, { label?: string; target?: string }>;
}

export interface SyncState {
  visible: boolean;
  done: number;
  total: number;
  step: string;
  stepTone: string;
  errorHead: string;
  errorDetail: string;
  errorLines: string[];
}

export interface AutoUpdateDialogState {
  open: boolean;
  agentId: number;
  loading: boolean;
  loadError: string;
  enabled: boolean;
  interval: string;
  min: number;
  max: number;
  defaultInterval: number;
  scopeText: string;
  resolvedCount: number;
  resolvedText: string;
  debugActive: boolean;
  debugChecked: boolean;
  debugError: string;
  branchText: string;
  lastAt: string;
  lastStatusText: string;
  lastStatusTone: string;
  lastError: string;
  saving: boolean;
  enableLocked: boolean;
}

export interface NewAgentForm {
  name: string;
  workPath: string;
  skills: string;
}

export interface WorkspaceAgentsOptions {
  openGitLabTab: () => void;
  getCscCredentials: () => { cloudIp: string; cloudPassword: string };
}

const DEBUG_WHY: Record<string, string> = {
  NOT_INITIALIZED: '执行机未初始化',
  NO_CREDENTIAL: '缺少 SSH 凭据',
  SSH_FAILED: 'SSH 连接失败',
  CLI_NOT_FOUND: '执行机上没找到 cs-cloud',
  CLI_FAILED: 'cs-cloud 执行出错',
  BAD_JSON: 'cs-cloud 输出无法解析',
};

const EMPTY_SKILL_STATUS: SkillStatusView = {
  text: '能力状态：检查中…',
  tone: 'var(--t3)',
  items: [],
  note: '',
  noteTone: 'var(--t3)',
};

export function useWorkspaceAgents(options: WorkspaceAgentsOptions) {
  const fb = useSettingsFeedback();
  const agents = shallowRef<WorkspaceAgent[]>([]);
  const loadFailed = ref(false);
  const credentials = shallowRef<CredentialRow[] | null>(null);
  const scopeCache = reactive<Record<number, string[]>>({});
  const bindingSel = reactive<Record<number, Record<string, string>>>({});
  const knowledge = reactive<Record<number, KnowledgeView>>({});
  const skillStatus = reactive<Record<number, SkillStatusView>>({});
  const debug = reactive<Record<number, DebugView>>({});
  const sync = reactive<Record<number, SyncState>>({});
  const syncForce = reactive<Record<number, boolean>>({});
  const busy = reactive<Record<string, boolean>>({});
  const skillInput = reactive<Record<number, string>>({});
  const skillHint = reactive<Record<number, { text: string; tone: string; itemType: string }>>({});
  const baselineOverride = reactive<Record<number, { agent: string; requiredAgent: string; saved: boolean }>>({});
  const editRows = reactive<Record<number, EnvRequirement[]>>({});
  const autoDialog = reactive<AutoUpdateDialogState>({
    open: false,
    agentId: 0,
    loading: false,
    loadError: '',
    enabled: false,
    interval: '12',
    min: 1,
    max: 168,
    defaultInterval: 12,
    scopeText: '全部能力',
    resolvedCount: 0,
    resolvedText: '',
    debugActive: false,
    debugChecked: true,
    debugError: '',
    branchText: '',
    lastAt: '',
    lastStatusText: '',
    lastStatusTone: 'var(--t3)',
    lastError: '',
    saving: false,
    enableLocked: false,
  });
  const newForm = reactive<NewAgentForm>({ name: '', workPath: '', skills: '' });
  const newEnvRows = ref<EnvRequirement[]>([]);
  const creating = ref(false);
  const createStatus = ref('');
  const knownProducts = shallowRef<string[] | null>(null);
  const sources = new Map<number, EventSource>();
  const skillStatusSeq = new Map<number, number>();
  const debugSeq = new Map<number, number>();
  const knowledgeSeq = new Map<number, number>();
  const hideSyncTimers = new Map<number, number>();
  let autoDialogReq = 0;
  let disposed = false;

  const currentUser = ref<{ userid?: string; name?: string; username?: string } | null>(
    window.currentUser || null,
  );
  function syncCurrentUser(): void {
    currentUser.value = window.currentUser || null;
  }
  window.addEventListener('dfx-user', syncCurrentUser);

  const me = computed<string | null>(() => {
    const u = currentUser.value;
    if (!u) return null;
    return String(u.userid || u.name || u.username || '') || null;
  });

  function agentById(id: number): WorkspaceAgent | undefined {
    return agents.value.find((a) => a.id === id);
  }

  function isBusy(key: string): boolean {
    return !!busy[key];
  }

  function setBusy(key: string, value: boolean): void {
    if (value) busy[key] = true;
    else delete busy[key];
  }

  function debugOf(id: number): DebugView {
    if (!debug[id]) {
      debug[id] = {
        open: readDebugUi().open,
        checked: readDebugUi().open,
        branch: readDebugUi().branch || '',
        listMessage: '',
        listTone: 'var(--t3)',
        candidates: [],
        step: '',
        stepTone: 'var(--t3)',
        state: '',
        stateTone: 'var(--t3)',
        busy: false,
      };
    }
    return debug[id];
  }

  function syncOf(id: number): SyncState {
    if (!sync[id]) {
      sync[id] = {
        visible: false,
        done: 0,
        total: 0,
        step: '',
        stepTone: 'var(--t3)',
        errorHead: '',
        errorDetail: '',
        errorLines: [],
      };
    }
    return sync[id];
  }

  function knowledgeOf(id: number): KnowledgeView {
    if (!knowledge[id]) {
      knowledge[id] = {
        sources: {},
        states: {},
        verdict: { text: '', tone: 'var(--t3)', title: '' },
        note: '',
        noteTone: 'var(--y)',
        types: {},
      };
    }
    return knowledge[id];
  }

  function baselineOf(id: number): KnowledgeCellView {
    const override = baselineOverride[id];
    const bl = override ? { agent: override.agent, changed: false, checked_at: '' } : agentById(id)?.my_runtime?.agent_baseline;
    if (!bl || (!bl.agent && !override)) {
      return {
        text: '未检查',
        tone: 'var(--t3)',
        title: '这台机器还没检查过默认 agent（cs-cloud 内置默认是 csc，不是 codex）。点「检查」读当前值并存库；点「初始化/刷新」会顺带纠正。',
      };
    }
    const isCodex = bl.agent === 'codex';
    const when = bl.checked_at ? `上次检查于 ${formatDate(bl.checked_at)}，` : '';
    if (override && !override.saved) {
      return {
        text: isCodex ? `${bl.agent}（未能存库）` : `${bl.agent || '未知'} ⚠ 不是 ${override.requiredAgent}`,
        tone: isCodex ? 'var(--g)' : 'var(--r)',
        title: `刚检查：当前是 ${bl.agent || '未知'}。这台机器还没初始化过，结果没有绑定行可存，刷新后会丢。点「初始化/刷新」会建立绑定并记录基线。`,
      };
    }
    return {
      text: isCodex ? `codex${bl.changed ? '（本次已纠正）' : ''}` : `${bl.agent} ⚠ 不是 codex`,
      tone: isCodex ? 'var(--g)' : 'var(--r)',
      title: isCodex
        ? `${when}已存库。机器配置可能后来被改过，可再点「检查」。`
        : `${when}所有会话跑在 ${bl.agent || '该 agent'} 上，能力和注入的变量不会生效。点「初始化/刷新」会改回 codex。`,
    };
  }

  function scopeTagsOf(id: number): string[] {
    return scopeCache[id] || [];
  }

  function scopeChipsOf(a: WorkspaceAgent): string[] {
    return workspaceScopeChips(a, scopeTagsOf(a.id));
  }

  function itemsOf(a: WorkspaceAgent): WorkspaceSkillItem[] {
    return workspaceItemList(a);
  }

  function envRequiredOf(a: WorkspaceAgent): EnvRequirement[] {
    return (a.required_env_vars || [])
      .map((r) => workspaceEnvRequirement(r))
      .filter((r): r is EnvRequirement => !!r);
  }

  function envBindingsOf(a: WorkspaceAgent): { env_var?: string; provider?: string; host?: string; label?: string }[] {
    const list = a.my_runtime?.env_bindings;
    return Array.isArray(list) ? list : [];
  }

  function envBoundCount(a: WorkspaceAgent): number {
    const required = envRequiredOf(a);
    const bindings = envBindingsOf(a).map((b) => ({ env_var: b.env_var, host: b.host }));
    return countBoundEnv(required, bindings);
  }

  function unboundEnvOf(a: WorkspaceAgent): string[] {
    const required = envRequiredOf(a);
    const bound = new Set(envBindingsOf(a).filter((b) => b && b.host && b.env_var).map((b) => b.env_var || ''));
    return required.filter((r) => r.source !== 'platform' && !bound.has(r.env_var)).map((r) => r.env_var);
  }

  function autoSummaryOf(a: WorkspaceAgent): { enabled: boolean; paused: boolean; interval: number; label: string } {
    return autoUpdateSummary(a.my_runtime);
  }

  function machSummaryOf(rt: WorkspaceRuntime): string {
    return [
      rt.cloud_ip || '—',
      `codex ${rt.codex_version || '—'}`,
      `cs-cloud ${rt.cs_cloud_version || '—'}`,
      `上次初始化 ${formatDate(rt.last_init_at)}`,
    ].join(' · ');
  }

  function envTargetOf(req: EnvRequirement, types?: Record<string, { target?: string }> | null): string {
    return envTypeTarget(req.type, req, types);
  }

  async function loadCredentials(force: boolean): Promise<void> {
    if (!force && credentials.value !== null) return;
    try {
      const d = await listCredentials();
      if (disposed) return;
      credentials.value = Array.isArray(d.credentials) ? d.credentials : [];
    } catch {
      if (disposed) return;
      credentials.value = null;
    }
  }

  function credentialOptionsFor(currentKey: string): { value: string; label: string; disabled?: boolean }[] {
    const list = credentials.value;
    if (list === null) return [{ value: '', label: '（凭据列表加载中…）', disabled: true }];
    if (!list.length) return [{ value: '', label: '（还没有保存任何凭据，请先到「凭据管理」添加）', disabled: true }];
    const out: { value: string; label: string; disabled?: boolean }[] = [{ value: '', label: '— 选择已保存的凭据 —' }];
    let matched = false;
    for (const c of list) {
      const key = credentialOptionKey({ provider: c.provider, host: c.host, label: c.label });
      if (key === currentKey) matched = true;
      out.push({
        value: key,
        label: `${c.provider} · ${c.host}${c.label ? ` · ${c.label}` : ''}${c.mine === false ? '（共享）' : ''}`,
      });
    }
    if (currentKey && !matched) out.push({ value: currentKey, label: `${currentKey}（凭据已不存在）` });
    return out;
  }

  function bindingKeyOf(a: WorkspaceAgent, envVar: string): string {
    const sel = bindingSel[a.id]?.[envVar];
    if (sel !== undefined) return sel;
    const found = envBindingsOf(a).find((b) => b && b.env_var === envVar);
    if (found && found.host) {
      return credentialOptionKey({ provider: found.provider, host: found.host, label: found.label });
    }
    return '';
  }

  function setBindingKey(a: WorkspaceAgent, envVar: string, key: string): void {
    if (!bindingSel[a.id]) bindingSel[a.id] = {};
    bindingSel[a.id][envVar] = key;
  }

  function skillInputValue(id: number): string {
    return skillInput[id] || '';
  }

  function setSkillInput(id: number, value: string): void {
    skillInput[id] = value;
  }

  function skillHintOf(id: number): { text: string; tone: string } {
    const h = skillHint[id];
    return h ? { text: h.text, tone: h.tone } : { text: '', tone: 'var(--t3)' };
  }

  function editRowsOf(a: WorkspaceAgent): EnvRequirement[] {
    if (!editRows[a.id]) editRows[a.id] = envRequiredOf(a);
    return editRows[a.id];
  }

  function skillStatusOf(id: number): SkillStatusView {
    return skillStatus[id] || EMPTY_SKILL_STATUS;
  }

  function syncStateOf(id: number): SyncState {
    return syncOf(id);
  }

  function isSyncForce(id: number): boolean {
    return !!syncForce[id];
  }

  function setSyncForce(id: number, value: boolean): void {
    syncForce[id] = value;
  }

  async function refreshSkillStatus(id: number): Promise<void> {
    const a = agentById(id);
    if (!a) return;
    const tags = scopeTagsOf(id);
    const seq = (skillStatusSeq.get(id) || 0) + 1;
    skillStatusSeq.set(id, seq);
    try {
      const d = await getWorkspaceSkillStatus(id, tags);
      if (disposed || skillStatusSeq.get(id) !== seq) return;
      if (!d.success) {
        skillStatus[id] = { text: `能力状态：查询失败（${d.error || '未知错误'}）`, tone: 'var(--y)', items: [], note: '', noteTone: 'var(--t3)' };
        return;
      }
      if (!d.ready) {
        const why = DEBUG_WHY[d.reason || ''] || d.reason || '无法查询';
        skillStatus[id] = { text: `能力状态：${why}`, tone: 'var(--y)', items: [], note: d.detail || '', noteTone: 'var(--t3)' };
        return;
      }
      const items = Array.isArray(d.items) ? d.items : [];
      const total = d.expected || 0;
      if (!total) {
        skillStatus[id] = {
          text: `能力状态：${tags.length ? `当前使用场景（${tags.join('、')}）没有条目` : '模板里没有条目'}`,
          tone: 'var(--t3)',
          items: [],
          note: '',
          noteTone: 'var(--t3)',
        };
        return;
      }
      const versionsChecked = d.versions_checked !== false;
      const missing = items.filter((x) => x.state === 'missing');
      const outdated = items.filter((x) => x.state === 'outdated');
      const current = items.filter((x) => x.state === 'current');
      const parts: string[] = [];
      if (current.length) parts.push(`${current.length} 个${versionsChecked ? '已安装最新' : '已安装'}`);
      if (outdated.length) parts.push(`${outdated.length} 个需更新`);
      if (missing.length) parts.push(`${missing.length} 个未安装`);
      const rank: Record<string, number> = { missing: 0, outdated: 1, current: 2 };
      const sorted = [...items].sort(
        (x, y) => (rank[x.state || ''] ?? 9) - (rank[y.state || ''] ?? 9) || (x.slug || '').localeCompare(y.slug || ''),
      );
      skillStatus[id] = {
        text: `能力状态（${tags.length ? `使用场景 ${tags.join('、')}` : '全部'}）：${parts.join('，')}（共 ${total} 个）`,
        tone: missing.length ? 'var(--r)' : outdated.length ? 'var(--y)' : versionsChecked ? 'var(--g)' : 'var(--t2)',
        items: sorted.map((x) => {
          const slug = x.slug || '';
          if (x.state === 'missing') return { slug, state: 'missing', text: `未安装${x.latest_version ? `（hub v${x.latest_version}）` : ''}` };
          if (x.state === 'outdated') return { slug, state: 'outdated', text: `v${x.local_version || '?'} → v${x.latest_version || '?'}` };
          if (x.state === 'current') {
            return {
              slug,
              state: 'current',
              text: x.local_version ? `v${x.local_version}${x.latest_version ? ' 已最新' : ' 已安装'}` : '已安装',
            };
          }
          return { slug, state: x.state || '', text: '' };
        }),
        note: versionsChecked ? '' : `无法比对最新版本：${d.versions_reason || '暂时拿不到 hub 版本'}。下面只确认是否已安装。`,
        noteTone: 'var(--t3)',
      };
    } catch {
      if (disposed || skillStatusSeq.get(id) !== seq) return;
      skillStatus[id] = { text: '能力状态：查询失败（网络错误）', tone: 'var(--y)', items: [], note: '', noteTone: 'var(--t3)' };
    }
  }

  async function toggleScopeTag(id: number, tag: string): Promise<void> {
    const cur = scopeTagsOf(id);
    const next = cur.includes(tag) ? cur.filter((t) => t !== tag) : [...cur, tag];
    scopeCache[id] = next;
    try {
      await saveScopeTags(id, next);
    } catch (error) {
      scopeCache[id] = cur;
      await refreshSkillStatus(id);
      fb.notify(`场景选择未保存：${errorText(error)}`, 'warning');
      return;
    }
    await refreshSkillStatus(id);
    const dbg = debugOf(id);
    if (dbg.open && dbg.branch) await checkDebugBranchQuietly(id);
  }

  async function knownProductCodes(): Promise<string[]> {
    if (knownProducts.value !== null) return knownProducts.value;
    try {
      const catalog = window.PlatformProduct?.catalog;
      if (catalog) {
        const resp = await catalog();
        const data = (await resp.json()) as { items?: { code?: string }[] };
        knownProducts.value = (data.items || []).map((x) => String(x.code || '').toLowerCase()).filter(Boolean);
      } else {
        const data = await apiJson<{ items?: { code?: string }[] }>('/api/platform-products', { parse: 'json-safe' });
        knownProducts.value = (data.items || []).map((x) => String(x.code || '').toLowerCase()).filter(Boolean);
      }
    } catch {
      return [];
    }
    return knownProducts.value;
  }

  async function editSkillTags(id: number, slug: string, currentTags: string[]): Promise<void> {
    const raw = await fb.prompt(`给 ${slug} 设置使用场景（逗号分隔；留空=清除）`, currentTags.join(','), { title: '设置使用场景' });
    if (raw === null) return;
    const tags = splitTagsText(raw);
    if (tags.length) {
      const known = await knownProductCodes();
      const unknown = unknownProductTags(tags, known);
      if (unknown.length) {
        const ok = await fb.confirm(
          `这些不是平台产品：${unknown.join('、')}\n平台产品只有：${known.join('、')}\n\n继续保存吗？（如果不是产品名而是自定义场景标签，可以照常保存）`,
          { title: '使用场景未识别', positiveText: '继续保存' },
        );
        if (!ok) return;
      }
    }
    try {
      const d = await patchWorkspaceSkill(id, slug, { tags });
      if (d.success === false) throw new Error(d.message || d.error || '保存失败');
      await load();
    } catch (error) {
      await fb.alert(`保存标签失败：${errorText(error)}`, { kind: 'error' });
    }
  }

  async function toggleItemType(id: number, slug: string, currentType: string | undefined): Promise<void> {
    const nextType = currentType === 'plugin' ? 'skill' : 'plugin';
    const label = nextType === 'plugin' ? '插件' : '技能';
    const ok = await fb.confirm(
      `把 ${slug} 标记为${label}？\n\n技能装到 skills/ 下，插件由 skillhub 按插件方式安装；标记错了会导致安装失败。`,
      { title: '切换条目类型', positiveText: '确定' },
    );
    if (!ok) return;
    try {
      const d = await patchWorkspaceSkill(id, slug, { type: nextType });
      if (d.success === false) throw new Error(d.message || d.error || '保存失败');
      await load();
    } catch (error) {
      await fb.alert(`切换类型失败：${errorText(error)}`, { kind: 'error' });
    }
  }

  function applyDebugListPayload(id: number, d: SkillDebugResponse): void {
    const dbg = debugOf(id);
    const bySlug: Record<string, { slug: string; exists?: boolean; commit?: string; reason?: string }> = {};
    for (const r of d.results || []) bySlug[r.slug] = r;
    const state = d.state || {};
    const cands = d.candidates || Object.keys(bySlug);
    const typeBySlug: Record<string, string> = {};
    for (const it of d.items || []) typeBySlug[it.slug] = it.type || 'skill';
    if (!cands.length) {
      dbg.listMessage = '当前使用场景没有可调试的条目';
      dbg.listTone = 'var(--t3)';
      dbg.candidates = [];
      return;
    }
    if (d.branch_ok === false) {
      dbg.listMessage = `执行机无法访问能力仓库：${d.branch_error || '未知原因'}`;
      dbg.listTone = 'var(--r)';
      dbg.candidates = [];
      return;
    }
    const checkedSet = new Set(Object.keys(state));
    dbg.listMessage = '';
    dbg.candidates = cands.map((slug) => {
      const r = bySlug[slug];
      const exists = !!(r && r.exists);
      const st = state[slug];
      const type = typeBySlug[slug] || 'skill';
      return {
        slug,
        plugin: type === 'plugin',
        exists,
        checked: exists && checkedSet.has(slug),
        status: exists ? (r && r.commit) || '' : (r && r.reason) || '未检查',
        statusTone: 'var(--t3)',
        badge: st ? `调试中 ${st.branch || '?'}@${st.commit || '?'}` : '',
      };
    });
  }

  async function checkDebugBranch(id: number, write = true): Promise<void> {
    const dbg = debugOf(id);
    if (dbg.busy) return;
    const branch = dbg.branch.trim();
    if (!branch) {
      dbg.listMessage = '先填分支名';
      dbg.listTone = 'var(--y)';
      return;
    }
    if (write) writeDebugUi({ branch });
    dbg.busy = true;
    dbg.listMessage = '检查中…';
    dbg.listTone = 'var(--t3)';
    try {
      const d = await getWorkspaceSkillsDebug(id, { branch, tags: scopeTagsOf(id) });
      if (disposed) return;
      if (d.success === false) throw new Error(d.message || d.error || '检查失败');
      applyDebugListPayload(id, d);
    } catch (error) {
      if (disposed) return;
      dbg.listMessage = `检查失败：${errorText(error)}`;
      dbg.listTone = 'var(--r)';
    } finally {
      dbg.busy = false;
    }
  }

  async function checkDebugBranchQuietly(id: number): Promise<void> {
    const dbg = debugOf(id);
    const branch = dbg.branch.trim();
    if (!branch) return;
    try {
      const d = await getWorkspaceSkillsDebug(id, { branch, tags: scopeTagsOf(id) });
      if (disposed) return;
      if (d.success === false) return;
      applyDebugListPayload(id, d);
    } catch {
      /* 静默重查：不覆盖用户看到的列表 */
    }
  }

  function debugStateText(d: SkillDebugResponse): { text: string; tone: string } {
    const state = d.state || {};
    const slugs = Object.keys(state);
    if (!slugs.length) return { text: '当前没有条目处于调试状态', tone: 'var(--t3)' };
    const typeBySlug: Record<string, string> = {};
    for (const it of d.items || []) typeBySlug[it.slug] = it.type || 'skill';
    return {
      text: `调试中：${slugs
        .map((slug) => {
          const st = state[slug];
          const plugin = typeBySlug[slug] === 'plugin' || st.type === 'plugin';
          return `${slug}${plugin ? '（插件）' : ''}（${st.branch || '?'}@${st.commit || '?'}）`;
        })
        .join('、')}`,
      tone: 'var(--g)',
    };
  }

  async function refreshDebug(id: number, opts: { collapseWhenIdle?: boolean } = {}): Promise<void> {
    const dbg = debugOf(id);
    const branch = dbg.branch.trim();
    const seq = (debugSeq.get(id) || 0) + 1;
    debugSeq.set(id, seq);
    try {
      const d = await getWorkspaceSkillsDebug(id, { branch: branch || undefined, tags: scopeTagsOf(id) });
      if (disposed || debugSeq.get(id) !== seq) return;
      if (d.success === false) throw new Error(d.message || d.error || '查询失败');
      const st = debugStateText(d);
      dbg.state = st.text;
      dbg.stateTone = st.tone;
      const slugs = Object.keys(d.state || {});
      if (!slugs.length && opts.collapseWhenIdle) {
        dbg.checked = false;
        dbg.open = false;
        writeDebugUi({ open: false });
        return;
      }
      if (branch && d.results) applyDebugListPayload(id, d);
    } catch (error) {
      if (disposed || debugSeq.get(id) !== seq) return;
      dbg.state = `查询调试状态失败：${errorText(error)}`;
      dbg.stateTone = 'var(--r)';
    }
  }

  async function syncDebugPanel(id: number): Promise<void> {
    const dbg = debugOf(id);
    try {
      const d = await getWorkspaceSkillsDebug(id, { tags: scopeTagsOf(id) });
      if (disposed) return;
      if (d.success === false) return;
      const slugs = Object.keys(d.state || {});
      if (!slugs.length) {
        dbg.checked = false;
        dbg.open = false;
        writeDebugUi({ open: false });
        return;
      }
      dbg.checked = true;
      dbg.open = true;
      const st = debugStateText(d);
      dbg.state = st.text;
      dbg.stateTone = st.tone;
      writeDebugUi({ open: true });
      if (dbg.branch) await checkDebugBranchQuietly(id);
    } catch {
      /* 拉不到状态就保持原样 */
    }
  }

  async function toggleDebug(id: number, checked: boolean): Promise<void> {
    const dbg = debugOf(id);
    dbg.checked = checked;
    dbg.open = checked;
    writeDebugUi({ open: !!checked });
    if (checked) await refreshDebug(id);
  }

  async function openAutoUpdate(id: number): Promise<void> {
    const req = ++autoDialogReq;
    Object.assign(autoDialog, { open: true, agentId: id, loading: true, loadError: '' });
    try {
      const d = await getAutoUpdate(id);
      if (req !== autoDialogReq || autoDialog.agentId !== id) return;
      if (d.success === false) throw new Error(d.message || d.error || '加载失败');
      const a = d.auto_update || {};
      const lim = d.limits || {};
      const dbgInfo = d.debug || {};
      const scopeTagsDlg = (a.scope_tags || []).filter(Boolean);
      const resolved = d.resolved_items || [];
      const branches = dbgInfo.branches || {};
      const branchNames = Object.keys(branches);
      const debugActive = dbgInfo.checked === true && dbgInfo.active === true;
      const info = autoStatusInfo(a.last_status);
      const enables = !!a.enabled;
      Object.assign(autoDialog, {
        loading: false,
        enabled: enables,
        interval: String(Number(a.interval_hours) || Number(lim.default_interval_hours) || 12),
        min: Number(lim.min_interval_hours) || 1,
        max: Number(lim.max_interval_hours) || 168,
        defaultInterval: Number(lim.default_interval_hours) || 12,
        scopeText: scopeTagsDlg.length ? scopeTagsDlg.join('、') : '全部能力',
        resolvedCount: resolved.length,
        resolvedText: resolved.length ? resolved.map((x) => x.slug).filter(Boolean).join('、') : '无（当前场景没有匹配的能力）',
        debugActive,
        debugChecked: dbgInfo.checked !== false,
        debugError: dbgInfo.error || '',
        branchText: branchNames.map((slug) => `${slug}@${branches[slug]?.branch || '?'}`).join('、'),
        lastAt: a.last_at || '',
        lastStatusText: info.text,
        lastStatusTone: info.tone,
        lastError: a.last_error || '',
        enableLocked: debugActive && !enables,
      });
    } catch (error) {
      if (req !== autoDialogReq || autoDialog.agentId !== id) return;
      autoDialog.loading = false;
      autoDialog.loadError = errorText(error);
    }
  }

  function closeAutoUpdate(): void {
    autoDialogReq++;
    autoDialog.open = false;
    autoDialog.loading = false;
  }

  async function saveAutoUpdateDialog(): Promise<void> {
    if (autoDialog.enableLocked) return;
    const interval = Number(autoDialog.interval);
    if (!Number.isInteger(interval) || interval <= 0) {
      fb.notify('间隔必须是整数小时', 'error');
      return;
    }
    const enabled = autoDialog.enabled;
    autoDialog.saving = true;
    try {
      const d = await saveAutoUpdate(autoDialog.agentId, { enabled, interval_hours: interval });
      if (d.success === false) throw new Error(d.message || d.error || '保存失败');
      autoDialog.open = false;
      fb.notify(enabled ? `已开启自动更新（每 ${interval} 小时）` : '已关闭自动更新', 'success');
      if (d.warning) fb.notify(d.warning, 'warning');
      await load();
    } catch (error) {
      fb.notify(errorText(error, '保存失败'), 'error');
    } finally {
      autoDialog.saving = false;
    }
  }

  function debugNeedsAutoOff(id: number): void {
    fb.notify('自动更新已开启，不能拉取调试分支；关掉自动更新后再拉取', 'warning');
    void openAutoUpdate(id);
  }

  async function installDebug(id: number): Promise<void> {
    const dbg = debugOf(id);
    const branch = dbg.branch.trim();
    if (!branch) {
      dbg.step = '先填分支名';
      dbg.stepTone = 'var(--y)';
      return;
    }
    const slugs = dbg.candidates.filter((c) => c.checked).map((c) => c.slug);
    if (!slugs.length) {
      dbg.step = '至少勾选一个能力';
      dbg.stepTone = 'var(--y)';
      return;
    }
    const ok = await fb.confirm(
      `把 ${slugs.length} 个能力切换成分支 ${branch}？\n\n${slugs.map((s) => `  · ${s}`).join('\n')}\n\n验证完记得点「恢复正式版」，否则会一直跑分支代码。`,
      { title: '拉取调试分支', positiveText: '开始拉取' },
    );
    if (!ok) return;
    dbg.busy = true;
    try {
      const d = await installWorkspaceDebug(id, { slugs, branch, tags: scopeTagsOf(id) });
      const r = d.result || {};
      const done = (r.installed || []).map((x) => `${x.slug}@${x.commit || ''}`);
      const failed = r.failures || [];
      if (d.success === false) {
        const bits: string[] = [];
        if (done.length) bits.push(`已切换：${done.join('、')}`);
        if (failed.length) bits.push(`失败：${failed.map((f) => `${f.slug}（${String(f.detail || '').split('\n')[0] || '未知原因'}）`).join('；')}`);
        dbg.step = `✗ ${d.message || bits.join('；') || d.error || '拉取失败'}`;
        dbg.stepTone = 'var(--r)';
        if (bits.length) dbg.state = bits.join(' ｜ ');
      } else {
        dbg.step = `✓ 已切换到 ${branch}：${done.join('、') || '（无变化）'}`;
        dbg.stepTone = 'var(--g)';
        const switched = new Set((r.installed || []).map((x) => x.slug));
        for (const c of dbg.candidates) if (switched.has(c.slug)) c.checked = false;
      }
      await refreshDebug(id);
      await refreshSkillStatus(id);
    } catch (error) {
      dbg.step = `✗ ${errorText(error)}`;
      dbg.stepTone = 'var(--r)';
    } finally {
      dbg.busy = false;
    }
  }

  async function restoreDebug(id: number): Promise<void> {
    const dbg = debugOf(id);
    const slugs = dbg.candidates.filter((c) => c.checked).map((c) => c.slug);
    const scope = slugs.length ? `勾选的 ${slugs.length} 个能力` : '本工作区能力组里处于调试中的能力';
    const ok = await fb.confirm(
      `恢复${scope}的正式版？\n\n会删掉调试目录（连同 .debug-branch.json），再从 skillhub 重新安装。${slugs.length ? '' : '\n\n（只处理处于调试状态的能力，其他不会被动）'}`,
      { title: '恢复正式版', positiveText: '恢复正式版', danger: true },
    );
    if (!ok) return;
    dbg.busy = true;
    try {
      const d = await restoreWorkspaceDebug(id, slugs);
      if (d.success === false) {
        dbg.step = `✗ ${d.message || d.error || '恢复失败'}`;
        dbg.stepTone = 'var(--r)';
        return;
      }
      const removed = d.result?.removed || [];
      if (removed.length) {
        dbg.step = `✓ 已恢复：${removed.join('、')}`;
        dbg.stepTone = 'var(--g)';
        const removedSet = new Set(removed);
        for (const c of dbg.candidates) if (removedSet.has(c.slug)) c.checked = false;
      } else {
        dbg.step = '没有能力处于调试状态，未做修改';
        dbg.stepTone = 'var(--t3)';
      }
      await refreshDebug(id, { collapseWhenIdle: true });
      await refreshSkillStatus(id);
    } catch (error) {
      dbg.step = `✗ ${errorText(error)}`;
      dbg.stepTone = 'var(--r)';
    } finally {
      dbg.busy = false;
    }
  }

  async function refreshSkillCheck(id: number): Promise<void> {
    const slug = (skillInput[id] || '').trim();
    const prevType = skillHint[id]?.itemType || '';
    if (!slug) {
      skillHint[id] = { text: '', tone: 'var(--t3)', itemType: prevType };
      return;
    }
    skillHint[id] = { text: '校验中...', tone: 'var(--t3)', itemType: prevType };
    try {
      const d = await checkWorkspaceSkill(slug);
      const before = skillHint[id]?.itemType || prevType;
      if (!d.success) {
        skillHint[id] = { text: d.error || '校验失败', tone: 'var(--r)', itemType: before };
        return;
      }
      if (!d.verified) {
        skillHint[id] = { text: `⚠️ 未校验（${d.reason || '无法连接 hub'}）`, tone: 'var(--y)', itemType: before };
        return;
      }
      if (d.exists) {
        skillHint[id] = {
          text: `✓ hub 上存在（${d.item_type === 'plugin' ? '插件' : '技能'}）${d.version ? `，版本 ${d.version}` : ''}`,
          tone: 'var(--g)',
          itemType: d.item_type || 'skill',
        };
      } else {
        skillHint[id] = { text: '✗ hub 上不存在该技能或插件', tone: 'var(--r)', itemType: before };
      }
    } catch {
      skillHint[id] = { text: '校验请求失败', tone: 'var(--r)', itemType: skillHint[id]?.itemType || prevType };
    }
  }

  async function addSkill(id: number): Promise<void> {
    const slug = (skillInput[id] || '').trim();
    if (!slug) return;
    const itemType = skillHint[id]?.itemType || undefined;
    try {
      const d = await addWorkspaceSkill(id, { slug, type: itemType });
      if (!d.success) {
        fb.notify(d.error || '添加失败', 'error');
        if (d.errors?.length) fb.notify(d.errors.join('；'), 'error');
        return;
      }
      const kind = d.item_type === 'plugin' ? '插件' : '技能';
      if (d.verified === false) {
        fb.notify(`已添加 ${kind} ${slug}（未校验：${d.reason || '无法连接 hub'}）`, 'warning');
      } else {
        fb.notify(`已添加${kind} ${slug}${d.version ? ` (v${d.version})` : ''}`, 'success');
      }
      skillInput[id] = '';
      skillHint[id] = { text: '', tone: 'var(--t3)', itemType: '' };
      await load();
    } catch (error) {
      fb.notify(`添加失败: ${errorText(error)}`, 'error');
    }
  }

  async function removeSkill(id: number, slug: string): Promise<void> {
    try {
      const d = await removeWorkspaceSkill(id, slug);
      if (!d.success) {
        fb.notify(d.error || '移除失败', 'error');
        return;
      }
      await load();
    } catch (error) {
      fb.notify(`移除失败: ${errorText(error)}`, 'error');
    }
  }

  async function deleteAgent(id: number): Promise<void> {
    const a = agentById(id);
    if (!a) return;
    let users: WorkspaceAgentUser[] = [];
    try {
      const data = await listWorkspaceAgentUsers(id);
      users = Array.isArray(data.users) ? data.users : [];
    } catch {
      users = [];
    }
    let ok: boolean;
    if (users.length) {
      const who = users
        .map((u) => {
          const eid = u.employee_id || '';
          const nm = u.employee_name ? `${u.employee_name}（${eid}）` : eid;
          const where = u.cloud_ip ? ` @ ${u.cloud_ip}` : '';
          const bad = u.init_status && u.init_status !== 'ok' ? ' · 未就绪' : '';
          return `  · ${nm}${where}${bad}`;
        })
        .join('\n');
      ok = await fb.confirm(
        `【警告】这个工作区正被 ${users.length} 人使用：\n\n${who}\n\n删除后：\n  1. 上述所有人的运行时绑定会一并删除，他们将无法再用这个工作区跑任务；\n  2. 他们需要重新初始化才能恢复；\n  3. 机器上的工作空间目录与文件不会被删除。\n\n确定要删除吗？`,
        { title: '删除工作区', positiveText: '删除', danger: true },
      );
    } else {
      ok = await fb.confirm('这个工作区目前没有使用者。删除后平台不再管理它（不会删除机器上的工作空间与文件）。继续？', { title: '删除工作区', positiveText: '删除', danger: true });
    }
    if (!ok) return;
    try {
      const d = await deleteWorkspaceAgent(id);
      if (d.success === false) throw new Error(d.error || '失败');
      await load();
    } catch (error) {
      await fb.alert(`删除失败：${errorText(error)}`, { kind: 'error' });
    }
  }

  async function createAgent(): Promise<void> {
    const name = newForm.name.trim();
    const workPath = newForm.workPath.trim();
    const skills = newForm.skills.split(',').map((s) => s.trim()).filter(Boolean);
    if (!name) {
      fb.notify('请填写工作区名', 'error');
      return;
    }
    if (!workPath) {
      fb.notify('请填写工作路径', 'error');
      return;
    }
    const rows = normalizeEnvRows(newEnvRows.value);
    const bad = invalidEnvVar(rows);
    if (bad) {
      fb.notify(`环境变量名不合法: "${bad.env_var}"（只能是字母数字下划线，不能以数字开头）`, 'error');
      return;
    }
    creating.value = true;
    createStatus.value = '创建中…';
    try {
      const d = await createWorkspaceAgent({ name, work_path: workPath, skills, required_env_vars: rows });
      if (d.success === false) {
        throw new Error((d.error || '创建失败') + (d.errors?.length ? `：${d.errors.join('；')}` : ''));
      }
      newForm.name = '';
      newForm.workPath = '';
      newForm.skills = '';
      newEnvRows.value = [];
      fb.notify(`已创建工作区：${name}`, 'success');
      await load();
    } catch (error) {
      fb.notify(`创建失败：${errorText(error)}`, 'error');
    } finally {
      creating.value = false;
      createStatus.value = '';
    }
  }

  async function initRuntime(id: number): Promise<void> {
    const creds = options.getCscCredentials();
    const cloudIp = creds.cloudIp.trim();
    const cloudPassword = creds.cloudPassword.trim();
    if (!cloudIp) {
      await fb.alert('请先在「CSC 执行机基础配置」里填写云端 VSCode 环境 IP', { kind: 'warning' });
      return;
    }
    if (!cloudPassword) {
      await fb.alert('请填写云端后台密码', { kind: 'warning' });
      return;
    }
    const key = `init-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await initWorkspaceRuntime(id, { cloud_ip: cloudIp, cloud_password: cloudPassword });
      if (d.ok === false) {
        const err = new Error((d.detail && d.detail.error) || d.error || '初始化失败') as Error & { code?: string };
        err.code = d.code;
        throw err;
      }
      if (d.capability_error) {
        await fb.alert(
          `工作区已绑定，但能力部署失败，工作区暂时还不能正常使用：\n\n${d.capability_error}\n\n排除原因后点「↻ 更新能力到执行机」重试，不需要重新初始化。`,
          { kind: 'warning' },
        );
      }
      const k = d.knowledge_inject || {};
      const cap = d.capabilities || null;
      const capNote = cap && cap.ok ? `，能力已部署${(cap.installed || []).length ? `（新装 ${(cap.installed || []).length} 个）` : ''}` : '';
      if (k.code === 'NO_REQUIREMENT' || k.code === 'NO_MAPPING') {
        fb.notify(`工作区已初始化${capNote}（模板没要求环境变量，无需注入）`, 'success');
      } else if (k.code === 'NO_BINDING') {
        fb.notify(`工作区已初始化${capNote}；模板要求的变量还没选凭据，选好后点「重新注入」`, 'warning');
      } else if (k.injected) {
        fb.notify(`工作区已初始化${capNote}，环境变量已注入${k.restarted ? '（codex 已重启）' : ''}`, 'success');
      } else {
        fb.notify(`工作区已初始化${capNote}，但环境变量未注入：${k.message || k.code || '未知原因'}`, 'error');
      }
      await load();
    } catch (error) {
      const err = error as Error & { code?: string };
      if (err && err.code === 'DEVICE_OFFLINE') {
        await fb.alert(`${err.message}\n\n绑定信息已保存，不需要重新填 IP 和密码；执行机恢复连接后再点一次「初始化」即可。`, { kind: 'error' });
      } else {
        await fb.alert(`初始化失败：${errorText(error)}`, { kind: 'error' });
      }
      await load();
    } finally {
      setBusy(key, false);
    }
  }

  async function baselineCheck(id: number): Promise<void> {
    const key = `baseline-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await checkAgentBaseline(id);
      if (d.ok === false) throw new Error(d.message || d.error || d.code || '检查失败');
      const isCodex = d.agent === d.required_agent;
      if (d.saved) {
        await load();
      } else {
        baselineOverride[id] = { agent: d.agent || '', requiredAgent: d.required_agent || 'codex', saved: false };
      }
      if (isCodex) fb.notify(`默认 agent 是 ${d.agent}，正常`, 'success');
      else {
        fb.notify(
          `默认 agent 是 ${d.agent || '未知'}，不是 ${d.required_agent}——所有会话会跑在 ${d.agent || '该 agent'} 上，能力和注入的变量都不生效。点「初始化/刷新」会纠正并写入记录。`,
          'error',
        );
      }
    } catch (error) {
      await fb.alert(`检查失败：${errorText(error)}`, { kind: 'error' });
    } finally {
      setBusy(key, false);
    }
  }

  async function toolsRefresh(id: number): Promise<void> {
    const key = `tools-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await refreshWorkspaceTools(id);
      if (d.success === false) throw new Error(d.message || d.error || '刷新失败');
      const t = d.tools || {};
      fb.notify(`已刷新：codex ${t.codex?.version || '未知'}，cs-cloud ${t.cs_cloud?.version || '未知'}`, 'success');
      await load();
    } catch (error) {
      fb.notify(`刷新执行机信息失败：${errorText(error)}`, 'error');
    } finally {
      setBusy(key, false);
    }
  }

  async function restartAgent(id: number): Promise<void> {
    const ok = await fb.confirm(
      '重启 codex 会中断这台执行机上正在跑的会话（通常几秒）。\ndaemon 不受影响，其它机器也不受影响。\n\n继续？',
      { title: '重启 codex', positiveText: '重启', danger: true },
    );
    if (!ok) return;
    const key = `restart-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await restartAgentOnHost(id);
      if (d.ok === false) throw new Error(d.message || d.error || d.code || '重启失败');
      fb.notify(d.message || 'codex 已重启', 'success');
      await load();
    } catch (error) {
      await fb.alert(`重启失败：${errorText(error)}`, { kind: 'error' });
    } finally {
      setBusy(key, false);
    }
  }

  async function repairAgent(id: number): Promise<void> {
    const ok = await fb.confirm(
      '修复会依次执行：\n  1. 升级 cs-cloud\n  2. 把默认 agent 纠正为 codex\n  3. 重启 codex\n  4. 重启 daemon\n\n第 4 步会让这台执行机上**所有**正在跑的会话中断。\n这是异常修复手段，执行机正常时不需要点。\n\n继续？',
      { title: '修复执行机', positiveText: '开始修复', danger: true },
    );
    if (!ok) return;
    const key = `repair-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await repairAgentHost(id);
      const lines = (d.steps || [])
        .map((s) => `${s.ok ? '✓' : '✗'} ${repairStepLabel(s.step || '')}：${s.message || ''}`)
        .join('\n');
      if (d.ok === false) {
        const head = d.failedStep ? `修复在「${repairStepLabel(d.failedStep)}」停下` : '修复失败';
        await fb.alert(`${head}\n\n${lines || d.message || d.code || ''}`, { kind: 'error' });
        return;
      }
      await fb.alert(`修复完成\n\n${lines}`, { kind: 'info' });
      await load();
    } catch (error) {
      await fb.alert(`修复失败：${errorText(error)}`, { kind: 'error' });
    } finally {
      setBusy(key, false);
    }
  }

  async function loadKnowledge(id: number): Promise<void> {
    const a = agentById(id);
    if (!a) return;
    const seq = (knowledgeSeq.get(id) || 0) + 1;
    knowledgeSeq.set(id, seq);
    try {
      const d: KnowledgeStatusResponse = await getKnowledgeStatus(id);
      if (disposed || knowledgeSeq.get(id) !== seq) return;
      applyKnowledgePayload(id, d.knowledge_inject || {});
    } catch (error) {
      if (disposed || knowledgeSeq.get(id) !== seq) return;
      const k = knowledgeOf(id);
      k.verdict = { text: `状态查询失败：${errorText(error)}`, tone: 'var(--r)', title: '' };
    }
  }

  function applyKnowledgePayload(id: number, k: KnowledgeInjectStatus): void {
    const a = agentById(id);
    const required = a ? envRequiredOf(a) : [];
    const sources: Record<string, KnowledgeCellView> = {};
    const states: Record<string, KnowledgeCellView> = {};
    const types = k.types || {};
    const entries = Array.isArray(k.entries) ? k.entries : [];
    if (k.code === 'DUPLICATE_BLOCK' || k.code === 'FOREIGN_TABLE') {
      for (const req of required) {
        states[req.env_var] = { text: '配置异常', tone: 'var(--r)', title: k.message || '' };
        if (req.source === 'platform') sources[req.env_var] = { text: '平台提供 · 取值中…', tone: 'var(--g)', title: '' };
      }
      knowledge[id] = {
        sources,
        states,
        verdict: {
          text: k.code === 'DUPLICATE_BLOCK' ? '✗ 配置损坏' : '✗ 无法写入',
          tone: 'var(--r)',
          title: k.message || '',
        },
        note: k.message || '',
        noteTone: 'var(--r)',
        types,
      };
      return;
    }
    const entryByVar = new Map<string, InjectEntry>();
    for (const e of entries) entryByVar.set(e.env_var, e);
    for (const req of required) {
      const e = entryByVar.get(req.env_var);
      if (req.source === 'platform' || (e && (e.literal || e.value !== undefined))) {
        sources[req.env_var] = knowledgeSourceView(e);
      }
      states[req.env_var] = knowledgeStateView(e);
    }
    const verdict = knowledgeVerdictView(k);
    let note = '';
    let noteTone = 'var(--y)';
    if (!entries.length && k.injected) {
      note = `本机配置里还有旧托管块（${(k.present || []).join(', ')}），与当前模板不符，建议清掉`;
    }
    knowledge[id] = { sources, states, verdict, note, noteTone, types };
  }

  function knowledgeCellState(id: number, envVar: string): KnowledgeCellView {
    const k = knowledgeOf(id);
    return k.states[envVar] || { text: '检查中…', tone: 'var(--t3)', title: '' };
  }

  function knowledgeCellSource(id: number, envVar: string): KnowledgeCellView {
    const k = knowledgeOf(id);
    return k.sources[envVar] || { text: '平台提供 · 取值中…', tone: 'var(--g)', title: '' };
  }

  function knowledgeVerdictOf(id: number): KnowledgeCellView {
    return knowledgeOf(id).verdict;
  }

  function knowledgeNoteOf(id: number): { text: string; tone: string } {
    const k = knowledgeOf(id);
    return { text: k.note, tone: k.noteTone };
  }

  function knowledgeTypesOf(id: number): Record<string, { label?: string; target?: string }> {
    return knowledgeOf(id).types;
  }

  async function saveRequirements(id: number): Promise<void> {
    const rows = normalizeEnvRows(editRows[id] || []);
    const bad = invalidEnvVar(rows);
    if (bad) {
      fb.notify(`环境变量名不合法: "${bad.env_var}"（只能是字母数字下划线，不能以数字开头）`, 'error');
      return;
    }
    const key = `save-req-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await updateWorkspaceAgent(id, { required_env_vars: rows });
      if (d.success === false) throw new Error(d.error || '保存失败');
      fb.notify('变量需求已保存。使用者需各自为这些变量选凭据', 'success');
      await load();
    } catch (error) {
      fb.notify(`保存失败: ${errorText(error)}`, 'error');
    } finally {
      setBusy(key, false);
    }
  }

  async function saveBindings(id: number): Promise<void> {
    const a = agentById(id);
    if (!a) return;
    const required = envRequiredOf(a);
    const selected: Record<string, string> = {};
    for (const req of required) {
      if (req.source === 'platform') continue;
      const key = bindingKeyOf(a, req.env_var);
      if (key) selected[req.env_var] = key;
    }
    const built = buildEnvBindings(required, selected);
    if (!built.bindings.length) {
      fb.notify('还没有为任何变量选择凭据', 'error');
      return;
    }
    const key = `save-bind-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await saveEnvBindings(id, { bindings: built.bindings });
      if (d.success === false) throw new Error(d.message || d.detail?.message || d.error || '保存失败');
      const skipped = built.total && built.incomplete.length ? `（${built.incomplete.length}/${built.total} 个变量留空，可随时补）` : '';
      fb.notify(`已保存 ${built.bindings.length} 项凭据选择${skipped}，点「重新注入」后生效`, 'success');
      await load();
      await loadKnowledge(id);
    } catch (error) {
      fb.notify(`保存失败: ${errorText(error)}`, 'error');
    } finally {
      setBusy(key, false);
    }
  }

  async function injectKnowledge(id: number): Promise<void> {
    const ok = await fb.confirm('重新注入会重启执行机上的 codex，正在进行的会话会被中断。继续？', { title: '重新注入环境变量', positiveText: '继续', danger: true });
    if (!ok) return;
    const key = `inject-${id}`;
    if (isBusy(key)) return;
    setBusy(key, true);
    try {
      const d = await injectKnowledgeToken(id);
      const k = d.knowledge_inject || {};
      if (k.injected) fb.notify(k.restarted ? '已注入并重启 codex，新会话即可用' : k.restart_message || '已注入', 'success');
      else fb.notify(k.message || '注入失败', 'error');
      await loadKnowledge(id);
    } catch (error) {
      fb.notify(`注入失败: ${errorText(error)}`, 'error');
    } finally {
      setBusy(key, false);
    }
  }

  function hideSyncLater(id: number): void {
    const prev = hideSyncTimers.get(id);
    if (prev !== undefined) window.clearTimeout(prev);
    const timer = window.setTimeout(() => {
      hideSyncTimers.delete(id);
      if (disposed) return;
      const s = sync[id];
      if (s) s.visible = false;
    }, 1200);
    hideSyncTimers.set(id, timer);
  }

  function syncSkills(id: number): void {
    if (!agentById(id)) return;
    const s = syncOf(id);
    Object.assign(s, {
      visible: true,
      done: 0,
      total: 0,
      step: '连接执行机…',
      stepTone: 'var(--t3)',
      errorHead: '',
      errorDetail: '',
      errorLines: [],
    });
    const existing = sources.get(id);
    if (existing) {
      existing.close();
      sources.delete(id);
    }
    const tags = scopeTagsOf(id);
    const url = workspaceSkillSyncStreamUrl(id, isSyncForce(id), tags);
    let finished = false;
    let es: EventSource;
    try {
      es = new EventSource(url, { withCredentials: true });
    } catch {
      s.step = '✗ 连接中断（同步可能仍在执行机上继续，稍后可再点更新核对状态）';
      s.stepTone = 'var(--r)';
      return;
    }
    sources.set(id, es);
    es.addEventListener('progress', (ev) => {
      try {
        const p = JSON.parse((ev as MessageEvent).data) as { done?: number; total?: number; phase?: string; message?: string };
        if (Number(p.total) > 0) {
          s.done = Number(p.done) || 0;
          s.total = Number(p.total) || 0;
        }
        s.step = p.message || p.phase || '';
        s.stepTone = p.phase === 'retry' ? 'var(--y)' : p.phase === 'failed' ? 'var(--r)' : 'var(--t3)';
      } catch {
        /* 进度事件解析失败不打断同步 */
      }
    });
    es.addEventListener('done', (ev) => {
      finished = true;
      es.close();
      sources.delete(id);
      let d: {
        ok?: boolean;
        error?: string;
        message?: string;
        reason?: string;
        result?: {
          installed?: string[];
          changed?: string[];
          repaired?: string[];
          reinstalled?: string[];
          skipped?: string[];
          failures?: { slug?: string; phase?: string; detail?: string; error?: string }[];
          detail?: string;
          dir?: string;
        };
      };
      try {
        d = JSON.parse((ev as MessageEvent).data) as typeof d;
      } catch {
        d = {};
      }
      const r = d.result || {};
      if (!d.ok) {
        const doneTxt = (r.installed || []).length ? `（已装：${(r.installed || []).join('、')}）` : '';
        const raw = String(r.detail || d.error || '').trim();
        const why = /429|Too Many Requests/i.test(raw)
          ? 'hub 限流 429：网关限制单条连接最多约 65 个资产请求，插件文件多（上百个）必然撞上；cs-cloud 失败后从头重下，重试无效。请改为逐个技能安装，或联系 hub 维护方调大上限。'
          : '';
        s.step = `✗ ${d.message || d.error || '同步失败'}${doneTxt}`;
        s.stepTone = 'var(--r)';
        s.errorHead = why ? `未装上 ${(r.failures || []).length} 个：${why}` : `未装上 ${(r.failures || []).length} 个`;
        s.errorLines = (r.failures || []).map((f) => {
          const stage = f.phase ? `（${f.phase === 'verify' ? '复验' : '安装'}）` : '';
          return `${f.slug || '未知能力'}${stage} ${f.error || ''}`;
        });
        s.errorDetail = raw;
        s.done = 0;
        s.total = 0;
        return;
      }
      if (d.reason === 'NO_SKILLS') {
        s.step = '当前使用场景（或能力组）没有条目，没有要装的';
        s.stepTone = 'var(--y)';
        s.visible = false;
        return;
      }
      const parts: string[] = [];
      if ((r.changed || []).length) parts.push(`升级 ${(r.changed || []).length} 个`);
      if ((r.repaired || []).length) parts.push(`补装 ${(r.repaired || []).length} 个（记录有、文件不在）`);
      if ((r.reinstalled || []).length) parts.push(`覆盖 ${(r.reinstalled || []).length} 个（版本未变）`);
      if ((r.skipped || []).length) parts.push(`已是最新 ${(r.skipped || []).length} 个`);
      const where = r.dir ? ` → ${r.dir}/skills` : '';
      s.step = `✓ ${parts.join('，') || '完成'}${where}`;
      s.stepTone = 'var(--g)';
      s.done = 1;
      s.total = 1;
      hideSyncLater(id);
      void refreshSkillStatus(id);
    });
    es.addEventListener('error', () => {
      if (finished) return;
      finished = true;
      es.close();
      sources.delete(id);
      s.step = '✗ 连接中断（同步可能仍在执行机上继续，稍后可再点更新核对状态）';
      s.stepTone = 'var(--r)';
      s.done = 0;
      s.total = 0;
    });
  }

  function formatDate(v: string | undefined): string {
    if (!v) return '—';
    return window.formatDateTime ? window.formatDateTime(v) : v;
  }

  async function load(): Promise<void> {
    loadFailed.value = false;
    try {
      const d = await listWorkspaceAgents();
      if (disposed) return;
      agents.value = d.workspace_agents || [];
    } catch {
      if (disposed) return;
      loadFailed.value = true;
      return;
    }
    for (const a of agents.value) {
      scopeCache[a.id] = normalizeScopeTags(a.my_runtime?.scope_tags);
      if (!bindingSel[a.id]) bindingSel[a.id] = {};
      if (!editRows[a.id]) editRows[a.id] = envRequiredOf(a);
      if (skillInput[a.id] === undefined) skillInput[a.id] = '';
      if (!skillHint[a.id]) skillHint[a.id] = { text: '', tone: 'var(--t3)', itemType: '' };
      delete baselineOverride[a.id];
    }
    if (disposed) return;
    await loadCredentials(true);
    if (disposed) return;
    for (const a of agents.value) {
      void refreshSkillStatus(a.id);
      void syncDebugPanel(a.id);
      void loadKnowledge(a.id);
    }
  }

  function dispose(): void {
    disposed = true;
    for (const es of sources.values()) es.close();
    sources.clear();
    for (const timer of hideSyncTimers.values()) window.clearTimeout(timer);
    hideSyncTimers.clear();
    window.removeEventListener('dfx-user', syncCurrentUser);
  }

  return {
    agents,
    loadFailed,
    credentials,
    autoDialog,
    newForm,
    newEnvRows,
    creating,
    createStatus,
    me,
    isBusy,
    load,
    dispose,
    agentById,
    debugOf,
    skillStatusOf,
    syncStateOf,
    isSyncForce,
    setSyncForce,
    knowledgeCellState,
    knowledgeCellSource,
    knowledgeVerdictOf,
    knowledgeNoteOf,
    knowledgeTypesOf,
    loadKnowledge,
    loadCredentials,
    scopeTagsOf,
    scopeChipsOf,
    toggleScopeTag,
    itemsOf,
    envRequiredOf,
    envBoundCount,
    unboundEnvOf,
    autoSummaryOf,
    machSummaryOf,
    envTargetOf,
    credentialOptionsFor,
    bindingKeyOf,
    setBindingKey,
    skillInputValue,
    setSkillInput,
    skillHintOf,
    editRows,
    editRowsOf,
    toggleItemType,
    editSkillTags,
    refreshSkillCheck,
    addSkill,
    removeSkill,
    deleteAgent,
    createAgent,
    initRuntime,
    baselineCheck,
    toolsRefresh,
    restartAgent,
    repairAgent,
    saveRequirements,
    saveBindings,
    injectKnowledge,
    syncSkills,
    refreshSkillStatus,
    baselineOf,
    debugToggle: toggleDebug,
    debugCheck: checkDebugBranch,
    debugInstall: installDebug,
    debugRestore: restoreDebug,
    debugRefresh: refreshDebug,
    debugNeedsAutoOff,
    openAutoUpdate,
    closeAutoUpdate,
    saveAutoUpdateDialog,
    formatDate,
  };
}

export type WorkspaceAgentsState = ReturnType<typeof useWorkspaceAgents>;
