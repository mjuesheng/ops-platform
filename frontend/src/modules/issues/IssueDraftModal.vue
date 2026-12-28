/**
 * 通用 Issue 弹窗（失败分析 / 流水线详情 / 日志详情 / 巡检详情共用）。
 *
 * 数据来源：草稿由调用方传入（见 issueDraft.ts），address/project/assignee/labels 在
 * loadConfig 时从 /api/gitlab/config 读取；Token 保存在服务端（/api/credentials）。
 * 行为契约对齐原 Web_UI/pages/issue-shared.js：字段校验、Token 弹窗、scoped 与非 scoped
 * 两种创建通道、成功回写（失败记录 issue_url / 日志 issue_url）、失败文案与刷新钩子。
 */
<script setup lang="ts">
import { ref, watch } from 'vue';
import { NButton, NCheckbox, NInput, NModal, useMessage } from 'naive-ui';
import { apiFetch } from '../../api/client';
import { getIssueGitlabConfig } from '../../api/issues';
import { resolveCredentialFromServer, saveCredentialToServer } from '../../api/credentials';
import { updateFailure } from '../../api/pipeline';
import type { IssueDraftPayload } from './issueDraft';

const showModel = defineModel<boolean>('show', { default: false });
const props = defineProps<{ draft: IssueDraftPayload }>();
const message = useMessage();

const sourceType = ref('failure');
const failureId = ref('');
const baseUrl = ref('');
const project = ref('');
const title = ref('');
const assignee = ref('');
const labels = ref('');
const description = ref('');
const notifyAssignee = ref(false);
const submitting = ref(false);

const tokenShow = ref(false);
const tokenDomain = ref('');
const tokenUrl = ref('');
const tokenInput = ref('');
const tokenSaving = ref(false);

function labelsText(value: unknown): string {
  if (Array.isArray(value)) return value.join(',');
  return typeof value === 'string' ? value : '';
}

function issueErrorText(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const record = body as Record<string, unknown>;
  const value = record.message || record.error;
  return typeof value === 'string' ? value : '';
}

async function loadGitlabConfig(): Promise<void> {
  try {
    const result = await getIssueGitlabConfig();
    if (result) {
      baseUrl.value = result.base_url || 'http://code.sangfor.org';
      project.value = result.project || '';
      assignee.value = result.assignee || '';
      labels.value = labelsText(result.labels);
    }
  } catch {
    baseUrl.value = 'http://code.sangfor.org';
  }
}

async function prepare(): Promise<void> {
  const draft = props.draft;
  sourceType.value = draft.sourceType || 'failure';
  failureId.value = draft.failureId ?? '';
  title.value = draft.title || '';
  description.value = draft.description || '';
  baseUrl.value = draft.baseUrl ?? '';
  project.value = draft.project ?? '';
  assignee.value = draft.assignee ?? '';
  labels.value = draft.labels ?? '';
  notifyAssignee.value = draft.notifyAssignee ?? false;
  if (draft.loadConfig) await loadGitlabConfig();
}

watch(
  showModel,
  (visible) => {
    if (visible) void prepare();
  },
  { immediate: true },
);

function openTokenModal(targetBaseUrl: string): void {
  let domain = targetBaseUrl;
  try {
    domain = new URL(targetBaseUrl).hostname;
  } catch {
    // 非标准地址时按原值展示
  }
  tokenDomain.value = domain;
  tokenUrl.value = targetBaseUrl;
  tokenInput.value = '';
  tokenShow.value = true;
}

async function saveToken(): Promise<void> {
  if (!tokenInput.value) {
    message.error('请输入令牌');
    return;
  }
  tokenSaving.value = true;
  try {
    await saveCredentialToServer(tokenUrl.value, tokenInput.value);
    message.success('令牌已保存到服务端');
    tokenShow.value = false;
    tokenInput.value = '';
  } catch (error) {
    message.error(`保存失败: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    tokenSaving.value = false;
  }
}

async function submitIssue(): Promise<void> {
  let projectValue = project.value;
  if (projectValue.startsWith('http://') || projectValue.startsWith('https://')) {
    try {
      projectValue = new URL(projectValue).pathname.replace(/^\//, '');
    } catch {
      // 保留原始输入，交由后端校验
    }
  }
  if (!title.value || !projectValue) {
    message.error('请填写标题和项目');
    return;
  }
  submitting.value = true;
  try {
    const token = await resolveCredentialFromServer(baseUrl.value);
    if (!token) {
      openTokenModal(baseUrl.value);
      return;
    }
    const issueBody: Record<string, unknown> = {
      title: title.value,
      description: description.value,
      labels: labels.value || undefined,
    };
    if (notifyAssignee.value && assignee.value) issueBody.assignee_username = assignee.value;
    const scoped = Boolean(window.PlatformProduct?.current());
    const response = scoped
      ? await apiFetch('/api/issues/create', {
          method: 'POST',
          body: {
            title: title.value,
            description: description.value,
            baseUrl: baseUrl.value,
            project: projectValue,
            token,
            labels: labels.value,
            assignee: notifyAssignee.value ? assignee.value : undefined,
          },
        })
      : await apiFetch(`${baseUrl.value}/api/v4/projects/${encodeURIComponent(projectValue)}/issues`, {
          method: 'POST',
          headers: { 'PRIVATE-TOKEN': token },
          body: issueBody,
        });
    if (!response.ok) {
      const contentType = response.headers.get('content-type') || '';
      let errorDetail = `HTTP ${response.status}`;
      try {
        if (contentType.includes('application/json')) {
          const errData: unknown = await response.json();
          errorDetail = issueErrorText(errData) || JSON.stringify(errData);
        }
      } catch {
        errorDetail = `HTTP ${response.status}`;
      }
      if (response.status === 401 || response.status === 403) {
        message.error('Token 已过期或无权限，请重新配置');
        openTokenModal(baseUrl.value);
      } else {
        message.error(`创建Issue失败: ${errorDetail}`);
      }
      return;
    }
    const payload: unknown = await response.json();
    const container = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    const data = (scoped ? container.issue : container) as Record<string, unknown> | undefined;
    const webUrl = data && typeof data.web_url === 'string' ? data.web_url : '';
    if (!webUrl) {
      const reason = data && typeof data.message === 'string' ? data.message : '未知错误';
      message.error(`创建失败: ${reason || '未知错误'}`);
      return;
    }
    if (sourceType.value === 'log' && failureId.value) {
      await apiFetch(`/api/ops/logs/${failureId.value}`, {
        method: 'PUT',
        body: { issue_url: webUrl },
      });
    } else if (sourceType.value === 'failure' && failureId.value) {
      await updateFailure(failureId.value, { issue_url: webUrl });
    }
    message.success('Issue创建成功');
    showModel.value = false;
    if (sourceType.value === 'log') {
      if (typeof window.filterLogDetailLogs === 'function') window.filterLogDetailLogs();
    } else if (sourceType.value === 'failure') {
      if (typeof window.loadTestSuiteData === 'function') window.loadTestSuiteData();
    }
    window.open(webUrl, '_blank');
  } catch (error) {
    message.error(`创建失败: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="showModel"
    preset="card"
    title="🔗 创建 GitLab Issue"
    :style="{ width: '700px', maxWidth: 'calc(100vw - 32px)' }"
    :mask-closable="!submitting"
  >
    <div id="issue-draft-modal" class="issue-draft-body">
      <div class="issue-draft-row">
        <label class="issue-draft-field">
          <span class="issue-draft-label">GitLab 地址</span>
          <NInput v-model:value="baseUrl" placeholder="http://code.sangfor.org" aria-label="GitLab 地址" />
        </label>
        <label class="issue-draft-field">
          <span class="issue-draft-label">项目</span>
          <NInput v-model:value="project" placeholder="00000/test" aria-label="项目" />
        </label>
      </div>
      <label class="issue-draft-field">
        <span class="issue-draft-label">标题</span>
        <NInput v-model:value="title" aria-label="标题" />
      </label>
      <div class="issue-draft-row issue-draft-row--assignee">
        <label class="issue-draft-field">
          <span class="issue-draft-label">指派人</span>
          <NInput v-model:value="assignee" placeholder="用户名" aria-label="指派人" />
        </label>
        <label class="issue-draft-field">
          <span class="issue-draft-label">标签</span>
          <NInput v-model:value="labels" placeholder="bug,test" aria-label="标签" />
        </label>
        <NCheckbox v-model:checked="notifyAssignee" class="issue-draft-notify">通知处理人</NCheckbox>
      </div>
      <label class="issue-draft-field">
        <span class="issue-draft-label">描述</span>
        <NInput
          v-model:value="description"
          type="textarea"
          :autosize="{ minRows: 8 }"
          class="issue-draft-desc"
          aria-label="描述"
        />
      </label>
    </div>
    <template #footer>
      <div class="issue-draft-footer">
        <NButton :disabled="submitting" @click="showModel = false">取消</NButton>
        <NButton
          id="issue-draft-submit-btn"
          type="primary"
          :loading="submitting"
          :disabled="submitting"
          @click="submitIssue"
        >
          创建
        </NButton>
      </div>
    </template>
  </NModal>

  <NModal
    v-model:show="tokenShow"
    preset="card"
    title="🔐 配置GitLab令牌"
    :style="{ width: '520px', maxWidth: 'calc(100vw - 32px)' }"
    :mask-closable="!tokenSaving"
  >
    <div id="issue-draft-token-modal" class="issue-draft-body">
      <p class="issue-draft-token-tip">为 {{ tokenDomain }} 配置 GitLab 访问令牌</p>
      <NInput v-model:value="tokenInput" type="password" placeholder="粘贴您的令牌" aria-label="GitLab 令牌" />
    </div>
    <template #footer>
      <div class="issue-draft-footer">
        <NButton :disabled="tokenSaving" @click="tokenShow = false">取消</NButton>
        <NButton type="primary" :loading="tokenSaving" :disabled="tokenSaving" @click="saveToken">保存</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.issue-draft-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.issue-draft-row {
  display: flex;
  gap: 16px;
  align-items: flex-end;
}
.issue-draft-field {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.issue-draft-label {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.issue-draft-notify {
  white-space: nowrap;
  padding-bottom: 6px;
}
.issue-draft-desc :deep(textarea) {
  font-family: monospace;
  font-size: var(--fs-13, 13px);
}
.issue-draft-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.issue-draft-token-tip {
  margin: 0;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}
</style>

<style>
#issue-draft-modal :is(.n-input, .n-input-number, .n-base-selection),
#issue-draft-token-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}
:root:not([data-theme='light']) #issue-draft-modal :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #issue-draft-token-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
