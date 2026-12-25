<script setup lang="ts">
/**
 * AI 助手页面：CSC-Codex 运行时会话 + 助手对话两个标签页。
 * 旧实现 Web_UI/pages/ai-assistant.js + ai-chat.js 已迁移到本组件。
 * 保留原有 DOM 锚点、class 与全局桥接（aichatCurrentCid、aichatSelectSession）。
 */
import { computed, onBeforeUnmount, onMounted, ref, type ComponentPublicInstance } from 'vue';
import { NButton } from 'naive-ui';
import {
  ensureMarked,
  pendingFromParams,
  stripCscNoise,
  stripPendingHash,
  type AiTab,
} from './aiAssistantModel';
import { useAssistantChat } from './useAssistantChat';
import { useRuntimeChat } from './useRuntimeChat';
import RuntimeMessageItem from './RuntimeMessage.vue';
import RuntimeSessionRow from './RuntimeSessionRow.vue';
import SessionCleanupModal from './SessionCleanupModal.vue';
import PermissionRecordsModal from './PermissionRecordsModal.vue';

const chat = useAssistantChat();
const runtime = useRuntimeChat();

const {
  messages: assistantMessages,
  isLoading: assistantLoading,
  loadingBubble,
  streamingContent,
  clearedNotice,
  draft: assistantDraft,
  quickActions,
  agentOptions,
  selectedAgent,
  assistantName,
  userLabel,
  formatMessageContent: formatAssistantContent,
  formatTimeFull,
  setMessagesBox: setAssistantMessagesBox,
  setDraftBox: setAssistantDraftBox,
  loadConfig,
  sendMessage,
  refreshHistory,
  clearConversation,
  applyAgent,
  applyQuickAction,
  onInput: onAssistantInput,
  initClientIp,
} = chat;

const {
  workspaces,
  workspaceOptions,
  workspaceAgentId,
  runtimeStatus,
  streamState,
  codexBanner,
  openInShenma,
  switchWorkspace,
  initRuntimePane,
  destroyRuntimePane,
  dispose: disposeRuntime,
  sessionsDirectory,
  listLoading,
  listError,
  currentCid,
  query: sessionQuery,
  groups,
  hasSessions,
  noSearchMatch,
  batchMode,
  batchCount,
  batchAllChecked,
  batchAllIndeterminate,
  batchDeleting,
  rowInfo,
  toggleChildren,
  toggleBatchMode,
  togglePick,
  toggleSelectAll,
  searchSessions,
  clearSessionSearch,
  loadSessions,
  loadWorkspaces,
  refreshSessions,
  newSession,
  selectSession,
  deleteSession,
  batchDelete,
  messages: runtimeMessages,
  placeholder,
  boxError,
  generating,
  thinking,
  historyMarker,
  draft: runtimeDraft,
  send: sendRuntime,
  applyPending,
  setMessagesBox: setRuntimeMessagesBox,
  setDraftBox: setRuntimeDraftBox,
  onDraftInput,
  toggleToolsGroup,
  toggleToolCmd,
  toggleToolOut,
  layoutStyle,
  setLayoutBox,
  onResizerPointerDown,
  onResizerDblClick,
  onResizerKeydown,
} = runtime;

const activeTab = ref<AiTab>('runtime');
const cleanupShow = ref(false);
const permissionsShow = ref(false);
const permissionsCid = ref<string | null>(null);

const assistantRows = computed(() =>
  assistantMessages.value.map((msg, index) => ({
    key: `${index}:${msg.role}:${msg.time}`,
    msg,
  })),
);
const searchQueryText = computed(() => sessionQuery.value.trim().toLowerCase());

function bindAssistantMessages(el: Element | ComponentPublicInstance | null): void {
  setAssistantMessagesBox(el instanceof HTMLElement ? el : null);
}
function bindAssistantDraft(el: Element | ComponentPublicInstance | null): void {
  setAssistantDraftBox(el instanceof HTMLTextAreaElement ? el : null);
}
function bindRuntimeMessages(el: Element | ComponentPublicInstance | null): void {
  setRuntimeMessagesBox(el instanceof HTMLElement ? el : null);
}
function bindRuntimeDraft(el: Element | ComponentPublicInstance | null): void {
  setRuntimeDraftBox(el instanceof HTMLTextAreaElement ? el : null);
}
function bindLayout(el: Element | ComponentPublicInstance | null): void {
  setLayoutBox(el instanceof HTMLElement ? el : null);
}

function switchTab(name: AiTab): void {
  activeTab.value = name;
  const hash = window.location.hash.replace(/^#\//, '#');
  const [base, queryString] = hash.split('?');
  if (base === '#ai-assistant') {
    const params = new URLSearchParams(queryString || '');
    params.set('tab', name);
    const nextHash = `#ai-assistant?${params.toString()}`;
    if (window.location.hash !== nextHash) window.ConsoleRouter?.replaceTab(nextHash);
  }
  if (name === 'runtime') initRuntimePane();
}

function stripPendingParams(): void {
  const next = stripPendingHash(window.location.hash);
  if (!next) return;
  window.ConsoleRouter?.replaceTab(next);
  const params = window.getPageParams?.('ai-assistant');
  if (!params) return;
  delete params.thread;
  delete params.prompt;
  delete params.anomaly;
  delete params.src;
}

const selectBridge = (cid: string): Promise<void> => selectSession(cid);

function registerBridges(): void {
  window.aichatSelectSession = selectBridge;
  if (window.aichatCurrentCid === undefined) window.aichatCurrentCid = null;
}
function unregisterBridges(): void {
  if (window.aichatSelectSession === selectBridge) delete window.aichatSelectSession;
}

async function activate(): Promise<void> {
  registerBridges();
  void initClientIp();
  // 消息里的 Markdown 依赖 marked，等它就绪再加载历史，避免首屏按纯文本渲染
  void ensureMarked()
    .catch(() => undefined)
    .then(() => loadConfig());
  const params = window.getPageParams?.('ai-assistant') || {};
  const wanted = params.tab;
  if (wanted === 'runtime' || wanted === 'assistant') activeTab.value = wanted;
  switchTab(activeTab.value);
  const pending = pendingFromParams(params) || window._aichatPending || null;
  if (pending) {
    window._aichatPending = null;
    void applyPending(pending).then(() => stripPendingParams());
  }
}

function deactivate(): void {
  destroyRuntimePane();
}

const onActivateEvent = (): void => {
  void activate();
};
const onDeactivateEvent = (): void => {
  deactivate();
};

function onAgentChange(event: Event): void {
  applyAgent((event.target as HTMLSelectElement).value);
}
function onWorkspaceChange(event: Event): void {
  void switchWorkspace((event.target as HTMLSelectElement).value);
}
function onBatchAllChange(event: Event): void {
  toggleSelectAll((event.target as HTMLInputElement).checked);
}
function onSearchInput(event: Event): void {
  searchSessions((event.target as HTMLInputElement).value);
}
function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    clearSessionSearch();
  }
}
function onAssistantKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void sendMessage();
  }
}
function onRuntimeKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    void sendRuntime();
  }
}

function openCleanup(): void {
  cleanupShow.value = true;
}
function onCleanupSaved(): void {
  void loadWorkspaces();
}
function onSessionsChanged(): void {
  void loadSessions();
}
function openPermissions(): void {
  const cid = currentCid.value;
  if (!cid) {
    window.alert('请先选择一个会话');
    return;
  }
  permissionsCid.value = cid;
  permissionsShow.value = true;
}

onMounted(() => {
  window.addEventListener('ai-assistant-activate', onActivateEvent);
  window.addEventListener('ai-assistant-deactivate', onDeactivateEvent);
  const pageEl = document.getElementById('page-ai-assistant');
  if (!pageEl || !pageEl.closest('#page-cache')) void activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('ai-assistant-activate', onActivateEvent);
  window.removeEventListener('ai-assistant-deactivate', onDeactivateEvent);
  unregisterBridges();
  disposeRuntime();
});

defineExpose({ activate, deactivate });
</script>

<template>
  <div class="ai-shell">
    <div class="ai-shell-bar">
      <div class="ai-tabs" role="tablist">
        <button
          class="ai-tab"
          :class="{ 'is-active': activeTab === 'runtime' }"
          data-ai-tab="runtime"
          role="tab"
          :aria-selected="activeTab === 'runtime'"
          @click="switchTab('runtime')"
        >
          CSC-Codex运行时会话
        </button>
        <button
          class="ai-tab"
          :class="{ 'is-active': activeTab === 'assistant' }"
          data-ai-tab="assistant"
          role="tab"
          :aria-selected="activeTab === 'assistant'"
          @click="switchTab('assistant')"
        >
          助手对话
        </button>
      </div>
      <div class="ai-toolbar">
        <!-- 助手对话工具栏 -->
        <div class="ai-toolbar-group" data-ai-pane="assistant" :hidden="activeTab !== 'assistant'">
          <select
            id="ai-agent-select"
            class="ai-agent-select"
            :value="selectedAgent"
            @change="onAgentChange"
          >
            <option v-for="opt in agentOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
          <NButton size="small" @click="clearConversation()">清除对话</NButton>
          <NButton size="small" title="刷新历史记录" @click="refreshHistory()">刷新</NButton>
        </div>
        <!-- 运行时会话工具栏 -->
        <div class="ai-toolbar-group" data-ai-pane="runtime" :hidden="activeTab !== 'runtime'">
          <select
            id="aichat-workspace"
            class="ai-workspace-select"
            title="选择工作区（只列你已初始化的）"
            :value="workspaceAgentId"
            @change="onWorkspaceChange"
          >
            <option v-for="opt in workspaceOptions" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </option>
          </select>
          <span id="aichat-runtime-status" class="ai-runtime-pill" :class="`is-${runtimeStatus.kind}`">
            {{ runtimeStatus.text }}
          </span>
          <span
            id="aichat-stream-status"
            class="rt-stream-pill"
            :class="`is-${streamState}`"
            :hidden="streamState === 'off'"
          >
            {{ streamState === 'live' ? '实时' : streamState === 'retry' ? '重连中' : '未连接' }}
          </span>
          <NButton size="small" title="按工作区配置会话保留天数" @click="openCleanup()">
            ⚙ 会话清理
          </NButton>
          <NButton size="small" title="在 CSC-Codex 工作流 web 打开会话" @click="openInShenma()">
            在CSC-Codex工作流web打开
          </NButton>
          <NButton size="small" title="查看当前会话的权限审批记录" @click="openPermissions()">
            审批记录
          </NButton>
          <NButton size="small" title="刷新会话列表" @click="refreshSessions()">刷新</NButton>
        </div>
      </div>
    </div>

    <!-- 标签一：助手对话（本地会话） -->
    <div class="ai-pane" data-ai-pane="assistant" :hidden="activeTab !== 'assistant'">
      <div class="ai-chat-container">
        <div id="ai-chat-messages" class="ai-chat-messages" :ref="bindAssistantMessages">
          <div
            v-for="row in assistantRows"
            :key="row.key"
            class="ai-message"
            :class="row.msg.role"
          >
            <div class="msg-header">
              <span class="msg-avatar">{{ row.msg.role === 'user' ? 'U' : 'A' }}</span>
              <span class="msg-sender">{{ row.msg.role === 'user' ? userLabel : assistantName }}</span>
              <span class="msg-time">{{ formatTimeFull(row.msg.time) }}</span>
            </div>
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div class="msg-content" v-html="formatAssistantContent(row.msg.content)"></div>
          </div>
          <div v-if="loadingBubble" class="ai-message assistant loading">
            <span class="dot"></span><span class="dot"></span><span class="dot"></span>
          </div>
          <div v-if="streamingContent !== null" class="ai-message assistant">
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div class="msg-content" v-html="formatAssistantContent(stripCscNoise(streamingContent))"></div>
          </div>
          <div v-if="clearedNotice" class="ai-chat-cleared">👋 对话已清除</div>
        </div>
        <div id="ai-quick-actions-container" class="ai-quick-actions">
          <button
            v-for="action in quickActions"
            :key="action.label"
            type="button"
            class="ai-quick-action"
            :data-prompt="action.prompt"
            @click="applyQuickAction(action.prompt)"
          >
            <span class="icon">{{ action.icon }}</span>{{ action.label }}
          </button>
        </div>
        <div class="ai-chat-footer">
          <textarea
            id="ai-chat-input"
            v-model="assistantDraft"
            rows="1"
            placeholder="输入您的问题..."
            :ref="bindAssistantDraft"
            @input="onAssistantInput"
            @keydown="onAssistantKeydown"
          ></textarea>
          <NButton id="ai-send-btn" type="primary" :disabled="assistantLoading" @click="sendMessage()">
            发送
          </NButton>
        </div>
      </div>
    </div>

    <!-- 标签二：运行时会话（shenma 云端会话） -->
    <div class="ai-pane" data-ai-pane="runtime" :hidden="activeTab !== 'runtime'">
      <div
        id="aichat-codex-banner"
        class="rt-codex-banner"
        :class="`is-${codexBanner.kind}`"
        :hidden="!codexBanner.visible"
      >
        {{ codexBanner.text }}
      </div>
      <div class="rt-layout" :style="layoutStyle" :ref="bindLayout">
        <aside class="rt-sidebar">
          <div class="rt-sidebar-head">
            <div class="rt-sidebar-actions">
              <NButton type="primary" class="rt-new-btn" @click="newSession()">新建会话</NButton>
              <NButton
                id="aichat-batch-toggle"
                class="rt-batch-toggle"
                :class="{ 'is-on': batchMode }"
                title="选择多个会话批量删除"
                @click="toggleBatchMode()"
              >
                {{ batchMode ? '退出批量' : '批量操作' }}
              </NButton>
            </div>
            <div class="rt-session-search">
              <svg class="rt-search-icon" viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="10.5" cy="10.5" r="6.5"></circle>
                <path d="M15.5 15.5 20 20"></path>
              </svg>
              <input
                id="aichat-session-search"
                type="search"
                autocomplete="off"
                placeholder="搜索会话标题 / ID / 目录"
                :value="sessionQuery"
                @input="onSearchInput"
                @keydown="onSearchKeydown"
              />
              <button
                type="button"
                class="rt-search-clear"
                title="清空搜索"
                @click="clearSessionSearch()"
              >
                ×
              </button>
            </div>
          </div>
          <!-- 点「批量操作」后每行出现勾选框，先勾选再点「删除所选」。
               父会话勾选会强制带上它的子会话；删父会话连带删子会话，
               删子会话不影响父会话（展开逻辑在后端 batch-delete）。 -->
          <div id="aichat-batch-bar" class="rt-batch-bar" :hidden="!batchMode">
            <label class="rt-batch-all" title="全选当前列表里的会话">
              <input
                id="aichat-batch-all"
                type="checkbox"
                :checked="batchAllChecked"
                :indeterminate="batchAllIndeterminate"
                @change="onBatchAllChange"
              />
              <span>全选</span>
            </label>
            <span id="aichat-batch-count" class="rt-batch-count">已选 {{ batchCount }} 项</span>
            <NButton
              type="error"
              size="small"
              class="rt-batch-exec"
              :disabled="batchCount === 0 || batchDeleting"
              @click="batchDelete()"
            >
              {{ batchDeleting ? '删除中…' : '删除所选' }}
            </NButton>
          </div>
          <div id="aichat-session-list" class="rt-session-list">
            <div v-if="listLoading" class="rt-loading">加载中...</div>
            <div v-else-if="listError" class="rt-empty">{{ listError }}</div>
            <div v-else-if="noSearchMatch" class="rt-empty">
              没有匹配「{{ searchQueryText }}」的会话<br />清空搜索框可恢复全部会话
            </div>
            <div v-else-if="!hasSessions" class="rt-empty">
              当前工作空间暂无会话<template v-if="sessionsDirectory"><br /><span
                  class="rt-empty-dir"
                  >{{ sessionsDirectory }}</span
                ></template
              ><br />点击上方「新建会话」开始
            </div>
            <template v-else>
              <template v-for="group in groups" :key="group.cid">
                <RuntimeSessionRow
                  :info="rowInfo(group.session, 0, group.children.length, group.expanded)"
                  @select="selectSession"
                  @toggle-children="toggleChildren"
                  @toggle-pick="togglePick"
                  @delete="deleteSession"
                />
                <div
                  v-if="group.children.length"
                  class="rt-session-children"
                  :class="{ 'is-collapsed': !group.expanded }"
                >
                  <template v-if="group.expanded">
                    <RuntimeSessionRow
                      v-for="child in group.children"
                      :key="child.id || child.session_id || child.cid"
                      :info="rowInfo(child, 1, 0, false)"
                      @select="selectSession"
                      @toggle-children="toggleChildren"
                      @toggle-pick="togglePick"
                      @delete="deleteSession"
                    />
                  </template>
                </div>
              </template>
            </template>
          </div>
        </aside>
        <!-- 拖动调整左栏宽度；双击恢复默认。宽度记在 localStorage -->
        <div
          id="rt-resizer"
          class="rt-resizer"
          role="separator"
          aria-orientation="vertical"
          tabindex="0"
          title="拖动调整左栏宽度，双击恢复默认"
          aria-label="调整会话列表宽度"
          @pointerdown="onResizerPointerDown"
          @dblclick="onResizerDblClick"
          @keydown="onResizerKeydown"
        ></div>
        <section class="rt-main">
          <div
            id="aichat-messages"
            class="rt-messages"
            :class="{ 'is-generating': generating }"
            :ref="bindRuntimeMessages"
          >
            <div v-if="boxError" class="rt-msg-error">
              <p class="rt-placeholder">{{ boxError.title }}</p>
              <p class="rt-msg-error-detail">{{ boxError.detail }}</p>
            </div>
            <template v-else>
              <p v-if="placeholder" class="rt-placeholder">{{ placeholder }}</p>
              <div v-if="runtimeMessages.length" class="rt-history-more">{{ historyMarker }}</div>
              <RuntimeMessageItem
                v-for="m in runtimeMessages"
                :key="m.key"
                :msg="m"
                @toggle-group="toggleToolsGroup(m)"
                @toggle-cmd="toggleToolCmd"
                @toggle-out="toggleToolOut"
              />
              <div
                v-if="thinking"
                id="aichat-thinking"
                class="rt-msg is-assistant rt-thinking"
                data-phase="thinking"
              >
                <div class="rt-msg-head">
                  AI<span class="rt-msg-phase">思考中</span>
                </div>
                <div class="rt-msg-body">
                  <span class="rt-dots"><i></i><i></i><i></i></span>
                  <span class="rt-thinking-text">思考中</span>
                </div>
              </div>
            </template>
          </div>
          <div class="rt-footer">
            <textarea
              id="aichat-input"
              v-model="runtimeDraft"
              rows="1"
              placeholder="输入消息，Enter 发送"
              :ref="bindRuntimeDraft"
              @input="onDraftInput()"
              @keydown="onRuntimeKeydown"
            ></textarea>
            <NButton id="aichat-send-btn" type="primary" :disabled="generating" @click="sendRuntime()">
              发送
            </NButton>
          </div>
        </section>
      </div>
    </div>

    <SessionCleanupModal
      :show="cleanupShow"
      :workspaces="workspaces"
      @update:show="cleanupShow = $event"
      @saved="onCleanupSaved"
      @sessions-changed="onSessionsChanged"
    />
    <PermissionRecordsModal
      :show="permissionsShow"
      :cid="permissionsCid"
      :workspace-agent-id="workspaceAgentId"
      @update:show="permissionsShow = $event"
    />
  </div>
</template>

<style scoped>
.ai-agent-select {
  min-width: 140px;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-3);
  color: var(--t1);
  font-size: var(--fs-13, 13px);
}

.ai-chat-cleared {
  padding: 40px;
  text-align: center;
  color: var(--t2);
}
</style>
