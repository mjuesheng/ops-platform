/**
 * 助手对话（本地会话标签）状态与行为。
 *
 * 对话历史按 agent 存 localStorage（键：ai-chat-history-<agentId>，经 aiProductStorageKey 按产品隔离）；
 * 回复走 /api/ai/chat 的 SSE 流（local_csc 内置助手 / csc 助手 / openclaw 三种分支）；
 * 页面进入时处理 ops 页面写入的巡检消息队列（ops_tc_switch_agent、ops_testclaw_messages）。
 */
import { computed, nextTick, ref } from 'vue';
import {
  clearAiSession,
  getAiConfig,
  getClientIp,
  postAiChatStream,
  type AiQuickAction,
} from '../../api/aiAssistant';
import {
  DEFAULT_QUICK_ACTIONS,
  SSE_IDLE_TIMEOUT_MS,
  aiProductStorageKey,
  formatMessageContent,
  formatTimeFull,
  formatTimeShort,
  getCSCConfig,
  getOpenClawConfig,
  normalizeAiConfig,
  parseChatStreamLine,
  stripCscNoise,
  userDisplayName,
  type AssistantMessage,
} from './aiAssistantModel';

export interface AiAgentOption {
  id: string;
  name: string;
  description: string;
  backend: string | null;
}

const BUILTIN_AGENT = 'platform_builtin';
const BUILTIN_AGENT_LABEL = '平台内置助手（本地）';

/** 带 5 分钟空闲超时的 reader.read()，避免上游挂死时 isLoading 永久卡住 */
export function readSseChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ReadableStreamReadResult<Uint8Array>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void reader.cancel('AI 响应超时（5 分钟无数据）').catch(() => undefined);
      reject(new Error('AI 响应超时（5 分钟无数据）'));
    }, SSE_IDLE_TIMEOUT_MS);
    reader.read().then(
      (chunk) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(chunk);
      },
      (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export function useAssistantChat() {
  const messages = ref<AssistantMessage[]>([]);
  const isLoading = ref(false);
  const loadingBubble = ref(false);
  const streamingContent = ref<string | null>(null);
  const clearedNotice = ref(false);
  const sessionId = ref<string | null>(null);
  const cscSessionId = ref<string | null>(null);
  const agentId = ref<string | null>(null);
  const defaultAgent = ref<string | null>(null);
  const agents = ref<AiAgentOption[]>([]);
  const quickActions = ref<AiQuickAction[]>(DEFAULT_QUICK_ACTIONS);
  const draft = ref('');
  let messagesBox: HTMLElement | null = null;
  let draftBox: HTMLTextAreaElement | null = null;
  let requestSeq = 0;

  const selectedAgent = computed(() => agentId.value || defaultAgent.value || BUILTIN_AGENT);
  const agentOptions = computed(() => [
    ...agents.value.map((a) => ({ value: a.id, label: a.name })),
    { value: BUILTIN_AGENT, label: BUILTIN_AGENT_LABEL },
  ]);
  const assistantName = computed(() => {
    const current = selectedAgent.value;
    return agents.value.find((a) => a.id === current)?.name || 'AI助手';
  });
  const userLabel = computed(() => {
    const baseUrl = getOpenClawConfig()?.baseUrl || '';
    const name = userDisplayName(baseUrl);
    return name ? `用户(${name})` : `用户(${window.clientIP || ''})`;
  });

  function setMessagesBox(el: HTMLElement | null): void {
    messagesBox = el;
  }

  function setDraftBox(el: HTMLTextAreaElement | null): void {
    draftBox = el;
  }

  function resetDraftHeight(): void {
    if (draftBox) draftBox.style.height = 'auto';
  }

  function scrollToBottom(): void {
    void nextTick(() => {
      if (messagesBox) messagesBox.scrollTop = messagesBox.scrollHeight;
    });
  }

  function getHistoryKey(id: string | null): string {
    return aiProductStorageKey(`ai-chat-history-${id || defaultAgent.value || BUILTIN_AGENT}`);
  }

  function getAgentBackend(id: string | null | undefined): string {
    const agent = agents.value.find((a) => a.id === (id || selectedAgent.value));
    return agent?.backend || 'openclaw';
  }

  function saveChatHistory(): void {
    try {
      localStorage.setItem(getHistoryKey(agentId.value || defaultAgent.value), JSON.stringify(messages.value));
    } catch (e) {
      console.error('Save history error:', e);
    }
  }

  async function loadConfig(): Promise<void> {
    try {
      const data = await getAiConfig();
      const config = data.config;
      if (config) {
        const normalized = normalizeAiConfig(config);
        defaultAgent.value = normalized.defaultAgent;
        agents.value = normalized.agents;
        quickActions.value = normalized.quickActions;
      } else {
        quickActions.value = DEFAULT_QUICK_ACTIONS;
      }
    } catch (err) {
      console.error('[AI] loadConfig error:', err);
      quickActions.value = DEFAULT_QUICK_ACTIONS;
      if (!defaultAgent.value) defaultAgent.value = BUILTIN_AGENT;
    }
    if (!defaultAgent.value) defaultAgent.value = BUILTIN_AGENT;
    await loadChatHistory();
  }

  function pushMessage(role: 'user' | 'assistant', content: string, time?: string): AssistantMessage {
    clearedNotice.value = false;
    const msg: AssistantMessage = { role, content, time: time || new Date().toISOString() };
    messages.value = [...messages.value, msg];
    scrollToBottom();
    return msg;
  }

  async function streamChatReply(body: Record<string, unknown>, seq: number = requestSeq): Promise<string> {
    const response = await postAiChatStream(body);
    if (seq !== requestSeq) return '';
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    loadingBubble.value = false;
    streamingContent.value = '';
    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('响应不包含可读数据流');
    }
    const decoder = new TextDecoder();
    let buffer = '';
    let fullContent = '';
    try {
      for (;;) {
        const { done, value } = await readSseChunk(reader);
        if (seq !== requestSeq) return '';
        if (done) {
          buffer += decoder.decode(); // 冲刷解码器尾部字节
          break;
        }
        if (!value) continue;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const json = parseChatStreamLine(line);
          if (!json) continue;
          if (json.content) {
            fullContent += json.content;
            streamingContent.value = fullContent;
            scrollToBottom();
          }
          if (json.error) {
            fullContent += `\n\n❌ 错误: ${json.error}`;
            streamingContent.value = fullContent;
            scrollToBottom();
          }
          if (json.done && json.session_id) cscSessionId.value = json.session_id;
        }
      }
      if (buffer.trim()) {
        const json = parseChatStreamLine(buffer);
        if (json?.content) {
          fullContent += json.content;
          streamingContent.value = fullContent;
          scrollToBottom();
        }
        if (json?.error) {
          fullContent += `\n\n❌ 错误: ${json.error}`;
          streamingContent.value = fullContent;
          scrollToBottom();
        }
        if (json?.done && json.session_id) cscSessionId.value = json.session_id;
      }
      return fullContent;
    } finally {
      void reader.cancel().catch(() => undefined);
      try {
        reader.releaseLock();
      } catch {
        // 流已释放
      }
    }
  }

  function finishReply(fullContent: string): void {
    streamingContent.value = null;
    loadingBubble.value = false;
    const text = stripCscNoise(fullContent);
    if (text) pushMessage('assistant', text);
    saveChatHistory();
  }

  async function sendMessage(): Promise<void> {
    const message = draft.value.trim();
    if (!message || isLoading.value) return;
    const effectiveAgentId = selectedAgent.value;
    const isCscAgent = getAgentBackend(effectiveAgentId) === 'csc';
    const isLocalCscAgent = effectiveAgentId === BUILTIN_AGENT;

    let requestBody: Record<string, unknown>;
    if (isLocalCscAgent) {
      if (!agentId.value) agentId.value = BUILTIN_AGENT;
      requestBody = {
        message,
        backend: 'local_csc',
        session_id: cscSessionId.value || null,
        stream: true,
      };
    } else if (isCscAgent) {
      const cscConfig = getCSCConfig();
      if (!cscConfig?.cloudIp || !cscConfig?.password || !cscConfig?.pluginPath) {
        window.showToast?.('请先在设置页面配置 CSC 信息', 'warning');
        return;
      }
      requestBody = {
        message,
        agent_id: 'csc_assistant',
        backend: 'csc',
        cloud_ip: cscConfig.cloudIp,
        cloud_password: cscConfig.password,
        plugin_path: cscConfig.pluginPath,
        session_id: cscSessionId.value || null,
        stream: true,
      };
    } else {
      const config = getOpenClawConfig();
      const baseUrl = config?.baseUrl || '';
      const hookToken = config?.hookToken || '';
      if (!baseUrl || !hookToken) {
        window.showToast?.('请先在设置页面配置 OpenClaw 服务地址和认证 Token', 'warning');
        return;
      }
      requestBody = { message, agent_id: selectedAgent.value, stream: true, base_url: baseUrl, hook_token: hookToken };
    }

    const seq = ++requestSeq;
    pushMessage('user', message);
    saveChatHistory();
    draft.value = '';
    resetDraftHeight();
    loadingBubble.value = true;
    isLoading.value = true;
    try {
      const full = await streamChatReply(requestBody, seq);
      if (seq !== requestSeq) return;
      finishReply(full);
    } catch (err) {
      if (seq !== requestSeq) return;
      loadingBubble.value = false;
      streamingContent.value = null;
      const msg = err instanceof Error ? err.message : String(err);
      pushMessage('assistant', `❌ 发送失败: ${msg}`);
    } finally {
      if (seq === requestSeq) isLoading.value = false;
    }
  }

  /** 读取历史 + 处理 ops 页面写入的巡检消息队列 */
  async function loadChatHistory(): Promise<void> {
    const switchToAgent = localStorage.getItem(aiProductStorageKey('ops_tc_switch_agent'));
    if (switchToAgent) {
      localStorage.removeItem(aiProductStorageKey('ops_tc_switch_agent'));
      agentId.value = switchToAgent;
    }
    const currentAgent = selectedAgent.value;
    const runSeq = requestSeq;

    clearedNotice.value = false;
    try {
      const key = getHistoryKey(currentAgent);
      const data = localStorage.getItem(key);
      if (data) {
        const parsed = JSON.parse(data) as AssistantMessage[];
        messages.value = Array.isArray(parsed) ? parsed : [];
      } else {
        messages.value = [];
      }
    } catch (e) {
      console.error('Load history error:', e);
    }

    try {
      const queue = JSON.parse(localStorage.getItem(aiProductStorageKey('ops_testclaw_messages')) || '[]') as Array<{
        agentId?: string;
        msgId?: string;
        alreadySent?: boolean;
        messages?: Array<{ role?: string; content?: string }>;
      }>;
      if (!Array.isArray(queue) || queue.length === 0) return;
      const matchingItems = queue.filter((item) =>
        item.agentId === currentAgent
        || (item.agentId === 'reliability_helper' && currentAgent !== 'personal')
        || (getAgentBackend(item.agentId) === 'csc' && getAgentBackend(currentAgent) === 'csc'));
      if (matchingItems.length === 0) return;
      // 只移除本助手匹配到的队列项，其他助手的待发巡检消息保留
      const remaining = queue.filter((item) => !matchingItems.includes(item));
      if (remaining.length) {
        localStorage.setItem(aiProductStorageKey('ops_testclaw_messages'), JSON.stringify(remaining));
      } else {
        localStorage.removeItem(aiProductStorageKey('ops_testclaw_messages'));
      }

      for (const item of matchingItems) {
        if (currentAgent !== selectedAgent.value || runSeq !== requestSeq) return; // 助手已切换/对话已清除，放弃本轮
        const lastUserMsg = item.messages?.[item.messages.length - 1];
        if (!lastUserMsg || lastUserMsg.role !== 'user') continue;
        const prompt = lastUserMsg.content;
        if (!prompt) continue;
        pushMessage('user', prompt);
        if (item.alreadySent) {
          pushMessage('assistant', '（巡检已下发，请等待报告推送回来）');
          continue;
        }
        loadingBubble.value = true;
        isLoading.value = true;
        const openclawConfig = getOpenClawConfig();
        const agentForRequest = item.agentId || currentAgent
          || openclawConfig?.defaultAgent || openclawConfig?.default_agent || 'reliability_helper';
        const isCscQueue = getAgentBackend(agentForRequest) === 'csc';
        const requestBody: Record<string, unknown> = isCscQueue
          ? (() => {
              const cscConfig = getCSCConfig();
              return {
                message: prompt,
                agent_id: 'csc_assistant',
                backend: 'csc',
                cloud_ip: cscConfig?.cloudIp || '',
                cloud_password: cscConfig?.password || '',
                plugin_path: cscConfig?.pluginPath || '',
                session_id: cscSessionId.value || null,
                stream: true,
              };
            })()
          : {
              message: prompt,
              agent_id: agentForRequest,
              stream: true,
              base_url: openclawConfig?.baseUrl || '',
              hook_token: openclawConfig?.hookToken || '',
            };
        try {
          const full = await streamChatReply(requestBody, runSeq);
          if (currentAgent !== selectedAgent.value || runSeq !== requestSeq) return;
          finishReply(full);
        } catch (err) {
          if (currentAgent !== selectedAgent.value || runSeq !== requestSeq) return;
          loadingBubble.value = false;
          streamingContent.value = null;
          const msg = err instanceof Error ? err.message : String(err);
          pushMessage('assistant', `发送失败: ${msg}`);
          saveChatHistory();
        } finally {
          if (currentAgent === selectedAgent.value && runSeq === requestSeq) isLoading.value = false;
        }
      }
    } catch (e) {
      console.error('Process queue error:', e);
    }
  }

  function refreshHistory(): void {
    window.showToast?.('对话历史已刷新', 'success');
  }

  function clearConversation(): void {
    requestSeq += 1; // 使在途回复失效
    isLoading.value = false;
    const key = getHistoryKey(agentId.value || defaultAgent.value);
    messages.value = [];
    sessionId.value = null;
    cscSessionId.value = null;
    streamingContent.value = null;
    loadingBubble.value = false;
    clearedNotice.value = true;
    try {
      localStorage.removeItem(key);
    } catch (e) {
      console.error('Clear history error:', e);
    }
    void clearAiSession().catch(() => {
      /* 清理远端会话失败不影响本地清空 */
    });
  }

  function applyAgent(value: string): void {
    agentId.value = value || defaultAgent.value || BUILTIN_AGENT;
    // 会话绑定在具体助手上，切助手必须重置
    requestSeq += 1; // 旧助手的在途回复与队列处理全部失效
    isLoading.value = false;
    loadingBubble.value = false;
    streamingContent.value = null;
    sessionId.value = null;
    cscSessionId.value = null;
    void loadChatHistory();
  }

  function applyQuickAction(prompt: string): void {
    draft.value = prompt;
  }

  function onInput(event: Event): void {
    const el = event.target as HTMLTextAreaElement | null;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }

  async function initClientIp(): Promise<void> {
    if (window.clientIP) return;
    try {
      const data = await getClientIp();
      window.clientIP = data.ip || '';
    } catch {
      /* 取不到客户端 IP 时用户名显示为空 */
    }
  }

  function messageTime(): string {
    return formatTimeShort(new Date());
  }

  return {
    messages,
    isLoading,
    loadingBubble,
    streamingContent,
    clearedNotice,
    draft,
    quickActions,
    agentOptions,
    selectedAgent,
    assistantName,
    userLabel,
    formatMessageContent,
    formatTimeFull,
    messageTime,
    setMessagesBox,
    setDraftBox,
    resetDraftHeight,
    loadConfig,
    sendMessage,
    loadChatHistory,
    refreshHistory,
    clearConversation,
    applyAgent,
    applyQuickAction,
    onInput,
    initClientIp,
  };
}

export type AssistantChatState = ReturnType<typeof useAssistantChat>;
