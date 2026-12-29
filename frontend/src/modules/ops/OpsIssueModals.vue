<!--
  OpsIssueModals.vue — 运维模块「提交 Issue」与「确认消息」双弹窗。
  由 OpsModalsHost.vue 挂载并通过 window._openLeakIssueModal(payload) 桥接调用；
  旧实现见 Web_UI/pages/ops.js（_openLeakIssueModal / submitTestclawIssue / confirmTcIssueSend），
  保留旧 DOM 锚点 id 与 `.modal` / `.modal.on` 显隐方式，文案、模板与 SSE 处理保持等价。
-->
<script setup lang="ts">
import { onBeforeUnmount, reactive, ref } from 'vue';
import { NButton, NCheckbox, NInput, NSelect, type SelectOption } from 'naive-ui';
import { Eye, EyeOff } from 'lucide-vue-next';
import type { LeakIssuePayload } from '../../api/monitor';
import {
  getGitlabConfigRaw,
  getIssueEnvVersionRaw,
  getUpgradeAuthInfoRaw,
} from '../../api/ops';
import { resolveCredentialFromServer } from '../../api/credentials';
import { postAiChatStream } from '../../api/aiAssistant';
import {
  aiProductStorageKey,
  getCSCConfig,
  getOpenClawConfig,
} from '../ai-assistant/aiAssistantModel';
import {
  DEFAULT_DESC_CONTENT,
  DEFAULT_GITLAB_PROJECT,
  DEFAULT_HCI_VERSION,
  DEFAULT_ISSUE_AGENT,
  DEFAULT_SCP_VERSION,
  ISSUE_AGENT_OPTIONS,
  appendChatHistory,
  appendTcQueue,
  buildChatHistoryMessages,
  buildIssueChatBody,
  buildIssueConfirmMessage,
  buildLeakFormValues,
  buildSshInfoBlock,
  buildTcQueueEntry,
  defaultLeakSshInfo,
  extractSseContent,
  gitlabTokenUrlCandidates,
  issueAgentLabel,
  readEnvVersion,
  readUpgradeAuthInfo,
  splitSseLines,
} from './opsIssueModel';

type PasswordField = 'gitlabToken' | 'frontendPass' | 'sshPass';
type PasswordVisibleState = Record<PasswordField, boolean | null>;

const issueVisible = ref(false);
const confirmVisible = ref(false);
const submitting = ref(false);
const confirming = ref(false);
const descContent = ref('');
const rawData = ref('');
const resultId = ref('');
const anomalyId = ref('');
const confirmText = ref('');
const selectedAgent = ref<string | null>(DEFAULT_ISSUE_AGENT);
const gotoAi = ref(false);
const agentOptions: SelectOption[] = ISSUE_AGENT_OPTIONS.map(
  (item) => ({ label: item.label, value: item.value }) as SelectOption,
);

const form = reactive({
  gitlabUrl: '',
  gitlabToken: '',
  gitlabProject: '',
  envIp: '',
  frontendUser: '',
  frontendPass: '',
  sshUser: '',
  sshPass: '',
  sshPort: '22',
});

/** null 表示尚未切换过（沿用旧 aria-label「显示或隐藏凭据」） */
const passwordVisible = reactive<PasswordVisibleState>({
  gitlabToken: null,
  frontendPass: null,
  sshPass: null,
});

let issueRequestSeq = 0;
let disposed = false;
let streamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;

function resetPasswordVisibility(): void {
  passwordVisible.gitlabToken = null;
  passwordVisible.frontendPass = null;
  passwordVisible.sshPass = null;
}

function togglePassword(field: PasswordField): void {
  passwordVisible[field] = passwordVisible[field] !== true;
}

function passwordInputType(field: PasswordField): 'text' | 'password' {
  return passwordVisible[field] === true ? 'text' : 'password';
}

function passwordAriaLabel(field: PasswordField): string {
  const state = passwordVisible[field];
  if (state === true) return '隐藏凭据';
  if (state === false) return '显示凭据';
  return '显示或隐藏凭据';
}

function closeIssueModal(): void {
  issueVisible.value = false;
}

function closeConfirmModal(): void {
  confirmVisible.value = false;
}

async function openLeakIssue(p: LeakIssuePayload): Promise<void> {
  const seq = ++issueRequestSeq;
  const clusterIp = p.clusterIp;

  // 清空表单（旧行为）
  form.gitlabToken = '';
  form.frontendUser = '';
  form.frontendPass = '';
  form.sshUser = '';
  form.sshPass = '';
  form.sshPort = '22';
  descContent.value = '';
  rawData.value = '';
  resultId.value = '';
  anomalyId.value = '';
  submitting.value = true;
  resetPasswordVisibility();

  // 拉取集群认证信息（失败忽略，按默认值）
  let sshInfo = defaultLeakSshInfo();
  try {
    const authRes = await getUpgradeAuthInfoRaw(clusterIp);
    if (authRes.ok) sshInfo = readUpgradeAuthInfo(authRes.data);
  } catch {
    // 认证信息读取失败时使用默认值
  }
  if (disposed || seq !== issueRequestSeq) {
    submitting.value = false;
    return;
  }

  // 拉取 GitLab 配置（失败忽略，按未配置提示）
  let gitlabUrl = '';
  let gitlabProject = DEFAULT_GITLAB_PROJECT;
  try {
    const cfgRes = await getGitlabConfigRaw();
    if (cfgRes.ok) {
      gitlabUrl = cfgRes.data.base_url || '';
      gitlabProject = cfgRes.data.project || gitlabProject;
    }
  } catch {
    // GitLab 配置读取失败时走未配置提示
  }
  if (disposed || seq !== issueRequestSeq) {
    submitting.value = false;
    return;
  }

  if (!gitlabUrl) {
    window.showToast?.('请先在设置中配置 GitLab 地址', 'error');
    return;
  }

  // 从服务端凭据表取 token（个人 > 共享；mq. 地址回落 http://）
  let savedToken: string | null = null;
  try {
    for (const candidate of gitlabTokenUrlCandidates(gitlabUrl)) {
      savedToken = await resolveCredentialFromServer(candidate);
      if (savedToken) break;
    }
  } catch {
    // 凭据解析失败按无 token 处理
  }
  if (disposed || seq !== issueRequestSeq) {
    submitting.value = false;
    return;
  }

  // 拉取真实 HCI/SCP 版本信息（失败保留降级文案）
  let hciVersion = DEFAULT_HCI_VERSION;
  let scpVersion = DEFAULT_SCP_VERSION;
  try {
    const versionRes = await getIssueEnvVersionRaw(clusterIp);
    if (versionRes.ok) {
      const version = readEnvVersion(versionRes.data);
      hciVersion = version.hciVersion;
      scpVersion = version.scpVersion;
    }
  } catch {
    // 版本信息读取失败时保留降级文案
  }
  if (disposed || seq !== issueRequestSeq) {
    submitting.value = false;
    return;
  }

  const values = buildLeakFormValues({
    payload: p,
    sshInfo,
    gitlabUrl,
    gitlabProject,
    savedToken: savedToken || '',
    hciVersion,
    scpVersion,
  });
  form.envIp = values.envIp;
  form.gitlabUrl = values.gitlabUrl;
  form.gitlabToken = values.gitlabToken;
  form.gitlabProject = values.gitlabProject;
  form.frontendUser = values.frontendUser;
  form.frontendPass = values.frontendPass;
  form.sshUser = values.sshUser;
  form.sshPass = values.sshPass;
  form.sshPort = values.sshPort;
  descContent.value = values.desc;
  rawData.value = values.rawData;
  anomalyId.value = '';
  submitting.value = false;
  issueVisible.value = true;
}

function submitIssue(): void {
  const envIp = form.envIp;
  const gitlabProject = form.gitlabProject;
  if (!envIp) {
    window.showToast?.('环境IP为空', 'error');
    return;
  }
  if (!gitlabProject) {
    window.showToast?.('请填写Issue项目地址', 'error');
    return;
  }
  const rawText = rawData.value || '';
  const desc = rawText || DEFAULT_DESC_CONTENT;
  descContent.value = desc;

  const sshInfoBlock = buildSshInfoBlock({
    ip: envIp,
    port: form.sshPort,
    user: form.sshUser,
    password: form.sshPass,
  });
  confirmText.value = buildIssueConfirmMessage({
    envIp,
    gitlabProject,
    frontendUser: form.frontendUser,
    frontendPass: form.frontendPass,
    sshUser: form.sshUser,
    sshPass: form.sshPass,
    sshPort: form.sshPort,
    gitlabToken: form.gitlabToken,
    descContent: desc,
    sshInfoBlock,
  });
  gotoAi.value = false;
  confirming.value = false;
  confirmVisible.value = true;
  issueVisible.value = false;
}

async function confirmIssue(): Promise<void> {
  if (confirming.value) return;
  const msg = confirmText.value.trim();
  const goto = gotoAi.value;
  const agentId = selectedAgent.value || DEFAULT_ISSUE_AGENT;

  const config = {
    cscConfig: agentId === 'csc_assistant' ? getCSCConfig() : null,
    openClawConfig:
      agentId === 'csc_assistant' || agentId === 'platform_builtin'
        ? null
        : getOpenClawConfig(),
  };
  const result = buildIssueChatBody(agentId, msg, config);
  if (!result.ok) {
    window.showToast?.(result.message, 'warning');
    return;
  }

  confirming.value = true;
  closeConfirmModal();

  if (goto) {
    // 写入 AI 队列，由 AI 页面读取并流式回复
    const now = Date.now();
    const queueKey = aiProductStorageKey('ops_testclaw_messages');
    localStorage.setItem(
      queueKey,
      appendTcQueue(localStorage.getItem(queueKey), buildTcQueueEntry(agentId, msg, now)),
    );
    localStorage.setItem(aiProductStorageKey('ops_tc_switch_agent'), agentId);
    window.switchPage?.('ai-assistant');
    return;
  }

  // 静默发送：直接请求 AI，保存到对话历史，弹提示
  window.showToast?.(`消息已发送给 ${issueAgentLabel(agentId)}`, 'success');
  const historyKey = `ai-chat-history-${agentId}`;
  try {
    const response = await postAiChatStream(result.body);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!response.body) throw new Error('响应无内容');
    const reader = response.body.getReader();
    streamReader = reader;
    const decoder = new TextDecoder();
    let buffer = '';
    let aiContent = '';
    for (;;) {
      if (disposed) {
        await reader.cancel().catch(() => undefined);
        return;
      }
      const { done, value } = await reader.read();
      if (disposed) return;
      if (done) break;
      buffer += decoder.decode(value, { stream: false });
      const split = splitSseLines(buffer);
      buffer = split.rest;
      for (const line of split.lines) aiContent += extractSseContent(line);
    }
    streamReader = null;
    const time = new Date().toISOString();
    const next = appendChatHistory(
      localStorage.getItem(historyKey),
      buildChatHistoryMessages(msg, aiContent, time),
    );
    if (next !== null) localStorage.setItem(historyKey, next);
  } catch {
    // 静默发送失败不提示（与旧实现一致）
  }
}

function cleanupStream(): void {
  disposed = true;
  issueRequestSeq += 1;
  const reader = streamReader;
  streamReader = null;
  if (reader) {
    void reader.cancel().catch(() => undefined);
  }
}

onBeforeUnmount(cleanupStream);

defineExpose({ openLeakIssue });
</script>

<template>
  <div
    id="testclaw-issue-modal"
    class="ops-modal"
    :class="{ on: issueVisible }"
    @click.self="closeIssueModal"
  >
    <div class="ops-modal-content" style="max-width: 700px; overflow: visible">
      <div class="ops-modal-header">
        <div class="ops-modal-title">提交Issue</div>
        <NButton size="small" @click="closeIssueModal">关闭</NButton>
      </div>
      <div class="ops-modal-body">
        <input type="hidden" id="tc-issue-result-id" :value="resultId">
        <input type="hidden" id="tc-issue-anomaly-id" :value="anomalyId">
        <input type="hidden" id="tc-issue-raw-data" :value="rawData">
        <div class="oi-fields">
          <div class="oi-group">
            <div class="oi-flex-2">
              <span class="filter-label">GitLab 地址</span>
              <NInput
                v-model:value="form.gitlabUrl"
                placeholder="http://code.sangfor.org"
                :input-props="{ id: 'tc-issue-gitlab-url' }"
                class="oi-input"
              />
            </div>
            <div class="oi-flex-1">
              <span class="filter-label">访问令牌</span>
              <NInput
                v-model:value="form.gitlabToken"
                :type="passwordInputType('gitlabToken')"
                placeholder="粘贴访问令牌"
                :input-props="{ id: 'tc-issue-gitlab-token' }"
                class="oi-input"
              >
                <template #suffix>
                  <button
                    type="button"
                    class="oi-eye"
                    :aria-label="passwordAriaLabel('gitlabToken')"
                    @click="togglePassword('gitlabToken')"
                  >
                    <EyeOff v-if="passwordVisible.gitlabToken === true" :size="14" />
                    <Eye v-else :size="14" />
                  </button>
                </template>
              </NInput>
            </div>
          </div>

          <div class="oi-group">
            <span class="filter-label">Issue项目地址</span>
            <NInput
              v-model:value="form.gitlabProject"
              placeholder="http://mq.code.sangfor.org/00000/dfx-issues"
              :input-props="{ id: 'tc-issue-gitlab-project' }"
              class="oi-input"
            />
          </div>

          <div class="oi-group">
            <div class="oi-flex-1">
              <span class="filter-label">环境IP</span>
              <NInput
                v-model:value="form.envIp"
                readonly
                :input-props="{ id: 'tc-issue-env-ip' }"
                class="oi-input"
              />
            </div>
            <div class="oi-flex-1">
              <span class="filter-label">前台用户</span>
              <NInput
                v-model:value="form.frontendUser"
                :input-props="{ id: 'tc-issue-frontend-user' }"
                class="oi-input"
              />
            </div>
            <div class="oi-flex-1">
              <span class="filter-label">前台密码</span>
              <NInput
                v-model:value="form.frontendPass"
                :type="passwordInputType('frontendPass')"
                :input-props="{ id: 'tc-issue-frontend-pass' }"
                class="oi-input"
              >
                <template #suffix>
                  <button
                    type="button"
                    class="oi-eye"
                    :aria-label="passwordAriaLabel('frontendPass')"
                    @click="togglePassword('frontendPass')"
                  >
                    <EyeOff v-if="passwordVisible.frontendPass === true" :size="14" />
                    <Eye v-else :size="14" />
                  </button>
                </template>
              </NInput>
            </div>
          </div>

          <div class="oi-group">
            <div class="oi-flex-1">
              <span class="filter-label">后台用户</span>
              <NInput
                v-model:value="form.sshUser"
                :input-props="{ id: 'tc-issue-ssh-user' }"
                class="oi-input"
              />
            </div>
            <div class="oi-flex-1">
              <span class="filter-label">后台密码</span>
              <NInput
                v-model:value="form.sshPass"
                :type="passwordInputType('sshPass')"
                :input-props="{ id: 'tc-issue-ssh-pass' }"
                class="oi-input"
              >
                <template #suffix>
                  <button
                    type="button"
                    class="oi-eye"
                    :aria-label="passwordAriaLabel('sshPass')"
                    @click="togglePassword('sshPass')"
                  >
                    <EyeOff v-if="passwordVisible.sshPass === true" :size="14" />
                    <Eye v-else :size="14" />
                  </button>
                </template>
              </NInput>
            </div>
            <div class="oi-flex-1">
              <span class="filter-label">SSH端口</span>
              <NInput
                v-model:value="form.sshPort"
                :input-props="{ id: 'tc-issue-ssh-port' }"
                class="oi-input"
              />
            </div>
          </div>

          <div class="oi-group">
            <span class="filter-label">描述</span>
            <NInput
              v-model:value="descContent"
              type="textarea"
              placeholder="请描述运维问题..."
              :autosize="{ minRows: 5, maxRows: 12 }"
              :input-props="{ id: 'tc-issue-desc' }"
              class="oi-input"
            />
          </div>
        </div>
      </div>
      <div class="ops-modal-footer">
        <NButton @click="closeIssueModal">取消</NButton>
        <NButton
          id="tc-issue-submit-btn"
          type="primary"
          :disabled="submitting"
          @click="submitIssue"
        >
          提交
        </NButton>
      </div>
    </div>
  </div>

  <div
    id="testclaw-issue-confirm-modal"
    class="ops-modal"
    :class="{ on: confirmVisible }"
    @click.self="closeConfirmModal"
  >
    <div class="ops-modal-content" style="max-width: 700px; overflow: visible">
      <div class="ops-modal-header">
        <div class="ops-modal-title">提交Issue消息确认</div>
        <NButton size="small" @click="closeConfirmModal">关闭</NButton>
      </div>
      <div class="ops-modal-body">
        <p class="oi-confirm-tip">请确认以下消息内容（可直接编辑）：</p>
        <NInput
          v-model:value="confirmText"
          type="textarea"
          :autosize="{ minRows: 12, maxRows: 18 }"
          :input-props="{ id: 'tc-issue-confirm-text' }"
          class="oi-confirm-text"
        />
        <div class="oi-confirm-row">
          <label class="oi-confirm-label" for="tc-issue-agent-select">调用 AI 工具</label>
          <NSelect
            id="tc-issue-agent-select"
            v-model:value="selectedAgent"
            class="oi-agent-select"
            :options="agentOptions"
          />
        </div>
        <div class="oi-confirm-row">
          <NCheckbox id="tc-issue-goto-ai" v-model:checked="gotoAi">
            跳转到AI运维助手对话界面
          </NCheckbox>
        </div>
      </div>
      <div class="ops-modal-footer">
        <NButton @click="closeConfirmModal">取消</NButton>
        <NButton
          id="tc-issue-confirm-btn"
          type="primary"
          :disabled="confirming"
          @click="confirmIssue"
        >
          {{ confirming ? '处理中...' : '确认' }}
        </NButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ops-modal {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 1000;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}
.ops-modal.on {
  display: flex;
}
.ops-modal-content {
  width: 95%;
  max-width: 800px;
  max-height: 85vh;
  padding: var(--console-dialog-gutter, 24px);
  overflow: auto;
  color: var(--t);
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--platform-radius, var(--radius));
  box-shadow: 0 12px 36px var(--shadow);
}
.ops-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 20px;
}
.ops-modal-title {
  color: var(--t1);
  font-size: var(--fs-16, 16px);
  font-weight: var(--fw-600, 600);
  line-height: 1.4;
}
.ops-modal-body {
  max-height: 65vh;
  margin-bottom: 20px;
  overflow-y: auto;
}
.ops-modal-footer {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
}
.oi-fields {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.oi-group {
  display: flex;
  gap: 16px;
  padding: 12px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--radius, 8px);
}
.oi-group > .oi-flex-1 > .filter-label,
.oi-group > .filter-label {
  display: block;
}
.oi-flex-2 {
  flex: 2;
  min-width: 0;
}
.oi-flex-1 {
  flex: 1;
  min-width: 0;
}
.oi-input {
  margin-top: 4px;
}
.oi-eye {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--t2);
  cursor: pointer;
}
.oi-confirm-tip {
  margin: 0 0 10px;
  color: var(--t);
  font-size: var(--fs-13, 13px);
}
.oi-confirm-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}
.oi-confirm-label {
  min-width: 90px;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
  cursor: pointer;
}
.oi-agent-select {
  width: 180px;
}
.oi-confirm-text {
  font-family: monospace;
}
.oi-confirm-text :deep(.n-input__textarea-el) {
  font-family: monospace;
  font-size: var(--fs-13, 13px);
  line-height: 1.6;
}
</style>

<style>
#testclaw-issue-modal :is(.n-input, .n-input-number, .n-base-selection),
#testclaw-issue-confirm-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}
:root:not([data-theme='light']) #testclaw-issue-modal :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #testclaw-issue-confirm-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
