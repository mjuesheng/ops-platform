/**
 * AI 配置标签的状态与行为（原 settings.js 的 loadSettingsAIConfig /
 * renderSettingsAIConfigUI 的 OpenClaw 部分 / testAIConnection / saveAIConfig /
 * addQuickAction / onQuickActionGlobalChange / removeQuickAction）。
 *
 * OpenClaw 的 base_url 与 hook_token 存在浏览器 cookie（nav.js 的 getOpenClawConfig），
 * 其余（agents 列表、默认 agent、温度、max_tokens、流式、全局快捷操作）走后端配置。
 * CSC 执行机配置有自己的保存入口（useCscExecutor），这里只负责子页签与 OpenClaw。
 */
import { computed, ref, shallowRef } from 'vue';
import { getSettingsAiConfig, saveSettingsAiConfig, testAiChat } from '../../api/settings';
import type { AiQuickActionItem, SettingsAiConfig } from '../../api/settings';
import { errorText } from './settingsFeedback';
import { useSettingsFeedback } from './useSettingsFeedback';

export interface QuickActionRow {
  key: string;
  icon: string;
  label: string;
  prompt: string;
  isGlobal: boolean;
}

export type AiSubTab = 'csc' | 'openclaw';

export const AI_SUB_TABS: { id: AiSubTab; label: string }[] = [
  { id: 'csc', label: '☁️ CSC 执行机' },
  { id: 'openclaw', label: '🤖 OpenClaw' },
];

function mergeQuickActions(global: AiQuickActionItem[], local: AiQuickActionItem[]): QuickActionRow[] {
  const seen = new Set<string>();
  const out: QuickActionRow[] = [];
  let seq = 0;
  const push = (a: AiQuickActionItem, isGlobal: boolean) => {
    const label = a.label || '';
    if (seen.has(label)) return;
    seen.add(label);
    out.push({
      key: `qa-${seq++}`,
      icon: a.icon || '🚀',
      label,
      prompt: a.prompt || '',
      isGlobal,
    });
  };
  global.forEach((a) => push(a, true));
  local.forEach((a) => push(a, false));
  return out;
}

export function useAiConfig() {
  const fb = useSettingsFeedback();
  const aiConfigData = shallowRef<SettingsAiConfig | null>(null);
  const subTab = ref<AiSubTab>('csc');
  const loading = ref(false);

  const baseUrl = ref('');
  const hookToken = ref('');
  const showToken = ref(false);
  const defaultAgent = ref('personal');
  const temperature = ref(0.7);
  const maxTokens = ref(2000);
  const stream = ref(true);
  const connectionStatus = ref<{ text: string; tone: string }>({ text: '未配置', tone: 'var(--t2)' });
  const quickActions = ref<QuickActionRow[]>([]);
  const saving = ref(false);
  let loadSeq = 0;

  const agents = computed<Record<string, { name?: string }>>(() => aiConfigData.value?.agents || {});

  const isConfigured = computed(() => Boolean(baseUrl.value && hookToken.value));

  const agentOptions = computed(() => {
    const list: { value: string; label: string }[] = [];
    list.push({ value: 'personal', label: agents.value.personal?.name || '内置助手（个人助手）' });
    Object.entries(agents.value).forEach(([id, info]) => {
      if (id === 'personal') return;
      list.push({ value: id, label: info.name || id });
    });
    return list;
  });

  /** 用已加载的配置与 cookie 回填 OpenClaw 表单（等价旧 renderSettingsAIConfigUI）。 */
  function applyForm(): void {
    const saved = window.getOpenClawConfig?.() || {};
    const b = saved.baseUrl || '';
    const t = saved.hookToken || '';
    baseUrl.value = b;
    hookToken.value = t;
    showToken.value = false;
    const cfg = aiConfigData.value || {};
    defaultAgent.value = cfg.openclaw?.default_agent || 'personal';
    const settings = cfg.settings || {};
    temperature.value = typeof settings.temperature === 'number' ? settings.temperature : 0.7;
    maxTokens.value = settings.max_tokens || 2000;
    stream.value = settings.stream !== false;
    connectionStatus.value = {
      text: b && t ? '已配置' : '未配置',
      tone: 'var(--t2)',
    };
    const globalActions: AiQuickActionItem[] = (cfg.quick_actions || []).map((a) => ({ ...a, isGlobal: true }));
    const localActions: AiQuickActionItem[] = (window.getOpenClawQuickActions?.() || []).map((a) => ({ ...a, isGlobal: false }));
    quickActions.value = mergeQuickActions(globalActions, localActions);
  }

  async function load(): Promise<void> {
    const seq = ++loadSeq;
    loading.value = true;
    try {
      const result = await getSettingsAiConfig();
      if (seq !== loadSeq) return;
      if (result.config) aiConfigData.value = result.config;
      applyForm();
    } catch {
      // 旧实现失败也继续渲染（用已有缓存/空配置）
    } finally {
      if (seq === loadSeq) loading.value = false;
    }
  }

  async function testConnection(): Promise<void> {
    const formBaseUrl = baseUrl.value.trim();
    const formHookToken = hookToken.value.trim();
    const saved = window.getOpenClawConfig?.() || {};
    const url = formBaseUrl || saved.baseUrl || '';
    const token = formHookToken || saved.hookToken || '';
    if (!url || !token) {
      connectionStatus.value = { text: '⚠️ 请先配置服务地址和 Token', tone: 'var(--y)' };
      fb.notify('请先填写并保存配置', 'warning');
      return;
    }
    connectionStatus.value = { text: '测试中...', tone: 'var(--y)' };
    try {
      const result = await testAiChat({
        message: 'ping',
        agent_id: '',
        base_url: url,
        hook_token: token,
      });
      if (result.error) throw new Error(result.error);
      connectionStatus.value = { text: '', tone: 'var(--t2)' };
      fb.notify('OpenClaw 服务连接成功', 'success');
    } catch (error) {
      connectionStatus.value = { text: `❌ 连接失败: ${errorText(error)}`, tone: 'var(--r)' };
    }
  }

  async function save(): Promise<void> {
    if (saving.value) return;
    const url = baseUrl.value.trim();
    const token = hookToken.value.trim();
    if (!url) {
      fb.notify('请输入 OpenClaw 服务地址', 'error');
      return;
    }
    if (!token) {
      fb.notify('请输入认证 Token', 'error');
      return;
    }
    try {
      new URL(url);
    } catch {
      fb.notify('服务地址格式不正确', 'error');
      return;
    }

    const globalActions: AiQuickActionItem[] = [];
    const localActions: AiQuickActionItem[] = [];
    quickActions.value.forEach((item) => {
      const icon = (item.icon || '').trim() || '🚀';
      const label = (item.label || '').trim();
      const prompt = (item.prompt || '').trim();
      if (!label || !prompt) return;
      const action = { icon, label, prompt };
      if (item.isGlobal) globalActions.push(action);
      else localActions.push(action);
    });

    // 与旧实现一致：先写 cookie，再提交后端
    window.saveOpenClawConfig?.(url, token);
    window.saveOpenClawQuickActions?.(localActions);

    const settings = {
      stream: stream.value,
      max_tokens: Number(maxTokens.value) || 2000,
      temperature: typeof temperature.value === 'number' ? temperature.value : 0.7,
    };
    const config = {
      openclaw: {
        base_url: url,
        hook_token: token,
        default_agent: defaultAgent.value.trim(),
      },
      quick_actions: globalActions,
      settings,
    };

    saving.value = true;
    try {
      const result = await saveSettingsAiConfig(config);
      if (result.success) {
        const prev = aiConfigData.value;
        if (prev) {
          prev.openclaw = {
            ...(prev.openclaw || {}),
            base_url: url,
            hook_token: token,
            default_agent: defaultAgent.value.trim(),
          };
          prev.quick_actions = globalActions;
          prev.settings = settings;
          aiConfigData.value = piClone(prev);
        }
        fb.notify('AI配置已保存', 'success');
      } else {
        fb.notify(`保存失败: ${result.error || '未知错误'}`, 'error');
      }
    } catch (error) {
      fb.notify(`请求失败: ${errorText(error)}`, 'error');
    } finally {
      saving.value = false;
      applyForm();
    }
  }

  function addQuickAction(): void {
    quickActions.value.push({
      key: `qa-${Date.now()}-${quickActions.value.length}`,
      icon: '🚀',
      label: '',
      prompt: '',
      isGlobal: false,
    });
  }

  async function onGlobalChange(row: QuickActionRow, next: boolean): Promise<void> {
    if (
      next
      && !(await fb.confirm('确认设为全局快捷操作？\n全局操作将保存到配置文件，所有用户均可使用。', {
        title: '设为全局快捷操作',
        positiveText: '设为全局',
      }))
    ) {
      return;
    }
    row.isGlobal = next;
  }

  async function removeQuickAction(row: QuickActionRow): Promise<void> {
    const msg = row.isGlobal
      ? '此快捷操作为全局配置，删除后所有用户将无法使用。确认删除？\n（需点击"保存配置"才会生效）'
      : '确认删除此快捷操作？\n（需点击"保存配置"才会生效）';
    if (!(await fb.confirm(msg, { title: '删除快捷操作', positiveText: '删除', danger: true }))) return;
    const index = quickActions.value.findIndex((r) => r.key === row.key);
    if (index >= 0) quickActions.value.splice(index, 1);
  }

  return {
    aiConfigData,
    subTab,
    loading,
    baseUrl,
    hookToken,
    showToken,
    defaultAgent,
    temperature,
    maxTokens,
    stream,
    connectionStatus,
    quickActions,
    saving,
    agents,
    isConfigured,
    agentOptions,
    applyForm,
    load,
    testConnection,
    save,
    addQuickAction,
    onGlobalChange,
    removeQuickAction,
  };
}

/** 浅拷贝配置对象，触发 shallowRef 更新而不改原引用。 */
function piClone(input: SettingsAiConfig): SettingsAiConfig {
  return JSON.parse(JSON.stringify(input)) as SettingsAiConfig;
}
