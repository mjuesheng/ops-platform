<script setup lang="ts">
/**
 * 同步 Issue 到其它仓库弹窗（问题表格每行「同步」按钮）。
 *
 * 数据：目标仓库来自 GET /api/gitlab/config 的 issue_repos（排除源仓库）；
 *       提交走 POST /api/issues/create，并携带源 Issue 信息（sourceIssueUrl/sourceIssueIid/sourceRepoName）。
 * Token：优先表单填写，其次从服务端凭据（按目标仓库域名）解析。
 */
import { computed, ref, watch } from 'vue';
import { NAlert, NButton, NFlex, NInput, NModal, NSelect, useMessage } from 'naive-ui';
import {
  createIssue,
  getIssueGitlabConfig,
  resolveIssueGitlabToken,
  type CreateIssueResult,
  type GitlabConfig,
} from '../../api/issues';
import type { IssueRow } from './issueModel';

const show = defineModel<boolean>('show', { default: false });
const props = withDefaults(
  defineProps<{
    source?: IssueRow | null;
  }>(),
  { source: null },
);
const emit = defineEmits<{
  synced: [result: CreateIssueResult];
}>();

const message = useMessage();
const config = ref<GitlabConfig | null>(null);
const loadingConfig = ref(false);
const submitting = ref(false);
const project = ref('');
const title = ref('');
const description = ref('');
const labelsText = ref('');
const assignee = ref('');
const token = ref('');

const normalizeProject = (value: string) => String(value || '').trim().replace(/\/+$/, '').toLowerCase();

const repoOptions = computed(() => {
  const sourceRepo = normalizeProject(props.source?.repoProject || '');
  return (config.value?.issue_repos || [])
    .filter((repo) => repo && repo.project && normalizeProject(repo.project) !== sourceRepo)
    .map((repo) => ({ label: `${repo.name || repo.project}（${repo.project}）`, value: repo.project || '' }));
});

const canSubmit = computed(() => !submitting.value && !!project.value && !!title.value.trim());

function resetForm() {
  const source = props.source;
  project.value = '';
  title.value = source?.title || '';
  description.value = source?.description || '';
  labelsText.value = (source?.labels || []).join(', ');
  assignee.value = '';
  token.value = '';
}

let configSeq = 0;
let session = 0;

async function loadConfig() {
  const seq = ++configSeq;
  loadingConfig.value = true;
  try {
    const cfg = await getIssueGitlabConfig();
    if (seq !== configSeq) return;
    config.value = cfg;
  } catch (err) {
    if (seq !== configSeq) return;
    message.error(err instanceof Error ? err.message : '读取 GitLab 仓库配置失败');
  } finally {
    if (seq === configSeq) loadingConfig.value = false;
  }
}

watch(
  () => show.value,
  (visible) => {
    session += 1;
    submitting.value = false;
    if (!visible) {
      configSeq += 1;
      loadingConfig.value = false;
      return;
    }
    resetForm();
    void loadConfig();
  },
);

async function submit() {
  if (submitting.value || !props.source) return;
  const source = props.source;
  const targetProject = project.value.trim();
  const issueTitle = title.value.trim();
  const descriptionText = description.value;
  const labels = labelsText.value.trim();
  const assigneeValue = assignee.value.trim();
  const tokenValue = token.value.trim();
  if (!targetProject) {
    message.error('请选择目标仓库');
    return;
  }
  if (!issueTitle) {
    message.error('标题不能为空');
    return;
  }
  const baseUrl = (() => {
    try {
      const url = new URL(targetProject);
      return `${url.protocol}//${url.host}`;
    } catch {
      return config.value?.base_url || '';
    }
  })();
  if (!baseUrl) {
    message.error(`目标仓库 URL 格式错误: ${targetProject}`);
    return;
  }
  const sessionId = session;
  submitting.value = true;
  try {
    const resolvedToken = tokenValue || (await resolveIssueGitlabToken(baseUrl)) || '';
    if (sessionId !== session) return;
    if (!resolvedToken) {
      let host = baseUrl;
      try {
        host = new URL(baseUrl).host;
      } catch {
        /* 保留 baseUrl 原文 */
      }
      message.error(`请先在「设置 → GitLab Token」配置 ${host} 的 Token，或在表单中手动填写`);
      return;
    }
    const result = await createIssue({
      title: issueTitle,
      description: descriptionText,
      baseUrl,
      project: targetProject,
      token: resolvedToken,
      assignee: assigneeValue,
      labels,
      sourceIssueUrl: source.webUrl || '',
      sourceIssueIid: source.iid,
      sourceRepoName: source.repoName || source.repoProject || '',
    });
    if (sessionId !== session) return;
    const url =
      result.url || result.issue_url || result.issue?.web_url || result.data?.web_url || '';
    message.success(url ? `同步成功：${url}` : '同步成功');
    emit('synced', result);
    show.value = false;
  } catch (err) {
    if (sessionId !== session) return;
    message.error(err instanceof Error ? err.message : '同步 Issue 失败');
  } finally {
    if (sessionId === session) submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    title="同步 Issue 到其它仓库"
    style="width: 680px; max-width: calc(100vw - 32px)"
    :mask-closable="!submitting"
    :closable="!submitting"
    :close-on-esc="!submitting"
  >
    <div id="issue-sync-to-repo-modal" class="issues-sync-repo-body">
      <div v-if="source" class="issues-sync-source">
        <span class="issues-sync-source-label">原始 Issue</span>
        <div class="issues-sync-source-line">
          <span class="issues-sync-source-iid">#{{ source.iid }}</span>
          <span class="issues-sync-source-title">{{ source.title }}</span>
        </div>
        <span class="issues-sync-source-repo">{{ source.repoName || source.repoProject || '未知仓库' }}</span>
      </div>

      <NAlert v-if="!repoOptions.length && !loadingConfig" type="warning" :show-icon="true" class="issues-sync-alert">
        没有可同步的其它仓库，请先在「问题管理设置」中添加多个 issue 仓库。
      </NAlert>

      <NFlex vertical :size="12">
        <div class="issues-sync-field">
          <span class="issues-sync-label">目标仓库 *</span>
          <NSelect
            v-model:value="project"
            :options="repoOptions"
            :loading="loadingConfig"
            :disabled="!repoOptions.length"
            placeholder="请选择目标仓库"
            aria-label="选择目标仓库"
          />
        </div>
        <div class="issues-sync-field">
          <span class="issues-sync-label">标题 *</span>
          <NInput v-model:value="title" placeholder="Issue 标题" aria-label="Issue 标题" />
        </div>
        <div class="issues-sync-field">
          <span class="issues-sync-label">描述</span>
          <NInput
            v-model:value="description"
            type="textarea"
            :autosize="{ minRows: 4, maxRows: 10 }"
            placeholder="Issue 描述（支持 Markdown）"
            aria-label="Issue 描述"
          />
        </div>
        <div class="issues-sync-field">
          <span class="issues-sync-label">标签（逗号分隔）</span>
          <NInput v-model:value="labelsText" placeholder="如 bug, 集群升级" aria-label="Issue 标签" />
        </div>
        <div class="issues-sync-field">
          <span class="issues-sync-label">指派人（GitLab 用户名，可空）</span>
          <NInput v-model:value="assignee" placeholder="如 zhangsan" aria-label="指派人" />
        </div>
        <div class="issues-sync-field">
          <span class="issues-sync-label">Token（可选）</span>
          <NInput
            v-model:value="token"
            type="password"
            show-password-on="click"
            placeholder="留空则使用已保存的 Token"
            aria-label="Token"
            :input-props="{ autocomplete: 'new-password' }"
          />
        </div>
        <NAlert type="info" :show-icon="true">
          Token 优先取上方填写的值；留空时按目标仓库域名读取「设置 → GitLab Token」中的配置。
        </NAlert>
      </NFlex>

      <NFlex align="center" justify="end" :size="8" class="issues-sync-actions">
        <NButton :disabled="submitting" @click="show = false">取消</NButton>
        <NButton type="primary" :loading="submitting" :disabled="!canSubmit" @click="submit">同步</NButton>
      </NFlex>
    </div>
  </NModal>
</template>

<style scoped>
.issues-sync-repo-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.issues-sync-source {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.issues-sync-source-label {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
.issues-sync-source-line {
  display: flex;
  gap: 6px;
  align-items: baseline;
  overflow: hidden;
}
.issues-sync-source-iid {
  color: var(--accent);
  flex: none;
  font-size: var(--fs-13, 13px);
}
.issues-sync-source-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-13, 13px);
}
.issues-sync-source-repo {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
.issues-sync-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.issues-sync-label {
  color: var(--text);
  font-size: var(--fs-12, 12px);
}
.issues-sync-actions {
  margin-top: 4px;
}
</style>
