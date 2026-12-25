<script setup lang="ts">
/**
 * 提交 Issue 弹窗（问题管理 · 提交 Issue）。
 *
 * 流程（迁移自生产 Web_UI/pages/issue-create.js）：
 *  1. 选择环境与模板（HCI/SCP 操作日志或告警日志）；
 *  2. 自动获取环境 SSH 信息并加载该环境历史巡检日志；
 *  3. 选中日志后由后端 /api/issues/render-template 渲染 Markdown；
 *  4. 填写标题与目标仓库，提交到 GitLab（/api/issues/create）。
 *
 * 状态：弹窗关闭保留已选环境与模板（生产口径：误关可继续），卸载时刷新由父页面负责。
 */
import { computed, h, ref, watch } from 'vue';
import {
  NButton,
  NDataTable,
  NEmpty,
  NFlex,
  NInput,
  NModal,
  NPagination,
  NSelect,
  NSpin,
  useMessage,
  type DataTableColumns,
} from 'naive-ui';
import {
  createIssue,
  fetchEnvSshInfo,
  fetchInspectionLogs,
  fetchIssueEnvOptions,
  getIssueGitlabConfig,
  renderIssueTemplate,
  resolveIssueGitlabToken,
  type EnvSshInfo,
  type GitlabConfig,
  type InspectionLogRow,
  type IssueEnvOption,
} from '../../api/issues';
import { formatDateTimeText } from './issueModel';

const show = defineModel<boolean>('show', { default: false });
const emit = defineEmits<{
  created: [payload: { url: string; title: string }];
}>();

const message = useMessage();

const TEMPLATE_OPTIONS = [
  { label: '请选择模板', value: '' },
  { label: 'HCI 操作日志', value: 'hci_ulog' },
  { label: 'HCI 告警日志', value: 'hci_alert' },
  { label: 'SCP 操作日志', value: 'scp_ulog' },
  { label: 'SCP 告警日志', value: 'scp_alert' },
];

const envOptions = ref<IssueEnvOption[]>([]);
const selectedEnvIp = ref('');
const selectedTemplate = ref('');
const sshInfo = ref<EnvSshInfo | null>(null);

const gitlabConfig = ref<GitlabConfig | null>(null);
const selectedProject = ref('');

const logs = ref<InspectionLogRow[]>([]);
const totalLogs = ref(0);
const currentPage = ref(1);
const pageSize = 30;
const searchKeyword = ref('');
const searchText = ref('');
const loadingLogs = ref(false);
const selectedLogId = ref<number | null>(null);
const renderedMarkdown = ref('');
const title = ref('');
const submitting = ref(false);
const initialized = ref(false);

let optionsSeq = 0;
let logsSeq = 0;
let renderSeq = 0;
let sshSeq = 0;

const repoOptions = computed(() => {
  const list: Array<{ label: string; value: string }> = [];
  const seen = new Set<string>();
  const push = (project: string | undefined, name?: string) => {
    const value = (project || '').trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    list.push({ label: name ? `${name}（${value}）` : value, value });
  };
  if (gitlabConfig.value?.project) push(gitlabConfig.value.project);
  for (const repo of gitlabConfig.value?.issue_repos || []) push(repo.project, repo.name);
  return list;
});

const templateLabel = computed(
  () => TEMPLATE_OPTIONS.find((item) => item.value === selectedTemplate.value)?.label || '',
);

const isAlert = computed(() => selectedTemplate.value === 'hci_alert' || selectedTemplate.value === 'scp_alert');

const canSubmit = computed(
  () => !submitting.value && !!renderedMarkdown.value && !!selectedProject.value && !!title.value.trim(),
);

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

async function loadOptions() {
  const seq = ++optionsSeq;
  try {
    const [envs, config] = await Promise.all([
      fetchIssueEnvOptions().catch(() => [] as IssueEnvOption[]),
      getIssueGitlabConfig().catch(() => null),
    ]);
    if (seq !== optionsSeq) return;
    envOptions.value = envs;
    gitlabConfig.value = config;
    if (!selectedProject.value && config) {
      selectedProject.value = (config.project || '').trim() || repoOptions.value[0]?.value || '';
    }
    initialized.value = true;
  } catch (err) {
    message.error(errorText(err, '加载提交 Issue 数据失败'));
  }
}

watch(show, (open) => {
  if (!open) {
    invalidateRender();
    return;
  }
  if (!initialized.value) void loadOptions();
});

function invalidateRender() {
  renderSeq += 1;
}

async function loadLogs() {
  const envIp = selectedEnvIp.value;
  const templateType = selectedTemplate.value;
  if (!envIp || !templateType) return;
  const seq = ++logsSeq;
  loadingLogs.value = true;
  try {
    const result = await fetchInspectionLogs({
      env_ip: envIp,
      log_type: templateType,
      page: currentPage.value,
      limit: pageSize,
      keyword: searchKeyword.value,
    });
    if (seq !== logsSeq) return;
    logs.value = result.data;
    totalLogs.value = result.total;
  } catch (err) {
    if (seq !== logsSeq) return;
    logs.value = [];
    totalLogs.value = 0;
    message.error(errorText(err, '加载历史日志失败'));
  } finally {
    if (seq === logsSeq) loadingLogs.value = false;
  }
}

async function onEnvChange(envIp: string) {
  logsSeq += 1;
  loadingLogs.value = false;
  const seq = ++sshSeq;
  selectedEnvIp.value = envIp;
  sshInfo.value = null;
  logs.value = [];
  totalLogs.value = 0;
  currentPage.value = 1;
  selectedLogId.value = null;
  renderedMarkdown.value = '';
  invalidateRender();
  if (!envIp) return;
  const info = await fetchEnvSshInfo(envIp).catch(() => null);
  if (seq !== sshSeq || selectedEnvIp.value !== envIp) return;
  sshInfo.value = info;
  if (selectedTemplate.value) void loadLogs();
}

function onTemplateChange(value: string) {
  selectedTemplate.value = value;
  logs.value = [];
  totalLogs.value = 0;
  currentPage.value = 1;
  selectedLogId.value = null;
  renderedMarkdown.value = '';
  invalidateRender();
  if (value && selectedEnvIp.value) void loadLogs();
}

function onSearchEnter() {
  searchKeyword.value = searchText.value.trim();
  currentPage.value = 1;
  void loadLogs();
}

function clearSearch() {
  searchText.value = '';
  searchKeyword.value = '';
  currentPage.value = 1;
  void loadLogs();
}

async function selectLog(log: InspectionLogRow) {
  selectedLogId.value = log.id;
  const seq = ++renderSeq;
  try {
    const markdown = await renderIssueTemplate({
      template_type: selectedTemplate.value,
      log_data: log,
      env_ip: selectedEnvIp.value,
      ssh_info: sshInfo.value,
    });
    if (seq !== renderSeq) return;
    renderedMarkdown.value = markdown;
    if (!title.value.trim()) {
      const action = log.action || log.alarm_name || log.object_type || '问题';
      title.value = `[${selectedEnvIp.value}] ${action}`;
    }
  } catch (err) {
    if (seq !== renderSeq) return;
    renderedMarkdown.value = '';
    message.error(errorText(err, '渲染 Issue 模板失败'));
  }
}

function logTime(log: InspectionLogRow): string {
  const value = log.start_time || log.create_time || log.begin_time || log.created_at || '';
  return formatDateTimeText(String(value || '')) || '—';
}

function logTitle(log: InspectionLogRow): string {
  const value = isAlert.value ? log.alarm_name || log.action : log.action || log.alarm_name;
  return String(value || '—');
}

function logObject(log: InspectionLogRow): string {
  const name = log.object_name || log.target || log.hostname || '';
  const prefix = log.object_type ? `${log.object_type} · ` : '';
  return `${prefix}${name || log.object_type || '-'}`;
}

function logDesc(log: InspectionLogRow): string {
  return String(log.description || log.error_msg || (isAlert.value ? log.alarm_name : '') || '无描述');
}

const logColumns = computed<DataTableColumns<InspectionLogRow>>(() => [
  {
    title: '时间',
    key: 'time',
    width: 150,
    render: (row) => h('span', { class: 'issues-log-time' }, logTime(row)),
  },
  {
    title: '操作',
    key: 'action',
    minWidth: 140,
    ellipsis: { tooltip: true },
    render: (row) => h('span', { class: 'issues-log-action' }, logTitle(row)),
  },
  {
    title: '对象',
    key: 'object',
    minWidth: 120,
    ellipsis: { tooltip: true },
    render: (row) => logObject(row),
  },
  {
    title: '描述',
    key: 'description',
    minWidth: 200,
    ellipsis: { tooltip: true },
    render: (row) => logDesc(row),
  },
]);

function logRowProps(row: InspectionLogRow) {
  return {
    class: row.id === selectedLogId.value ? 'issues-log-row is-selected' : 'issues-log-row',
    onClick: () => {
      if (row.id === selectedLogId.value) return;
      void selectLog(row);
    },
  };
}

async function submit() {
  if (submitting.value) return;
  const issueTitle = title.value.trim();
  if (!issueTitle) {
    message.warning('请填写 Issue 标题');
    return;
  }
  if (!renderedMarkdown.value) {
    message.warning('请先选择日志生成模板');
    return;
  }
  const project = selectedProject.value.trim();
  if (!project) {
    message.warning('请选择目标仓库');
    return;
  }
  const baseUrl = (gitlabConfig.value?.base_url || '').trim()
    || (project.startsWith('http') ? project : '');
  submitting.value = true;
  try {
    let token = baseUrl ? await resolveIssueGitlabToken(baseUrl) : null;
    if (!token) {
      message.error('缺少Token，请先在「设置 → GitLab Token」配置目标仓库域名对应的Token');
      return;
    }
    const result = await createIssue({
      title: issueTitle,
      description: renderedMarkdown.value,
      baseUrl,
      project,
      token,
    });
    const url = result.url || result.issue_url || result.issue?.web_url || result.data?.web_url || '';
    message.success(url ? `Issue 创建成功：${url}` : 'Issue 创建成功');
    emit('created', { url, title: issueTitle });
    renderedMarkdown.value = '';
    invalidateRender();
    selectedLogId.value = null;
    title.value = '';
    show.value = false;
  } catch (err) {
    message.error(errorText(err, '创建 Issue 失败'));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    title="提交 Issue"
    style="width: 1120px; max-width: calc(100vw - 32px)"
    :mask-closable="!submitting"
  >
    <div id="issue-create-modal" class="issues-create-body">
      <div class="issues-create-grid">
        <section class="issues-create-col" aria-label="环境与日志">
          <div class="issues-create-field">
            <label class="issues-create-label" for="issue-create-env">环境</label>
            <NSelect
              :value="selectedEnvIp || null"
              :options="envOptions"
              filterable
              size="small"
              placeholder="请选择环境"
              aria-label="选择环境"
              @update:value="(value: string | null) => void onEnvChange(value || '')"
            />
          </div>
          <div class="issues-create-field">
            <label class="issues-create-label" for="issue-create-template">问题模板</label>
            <NSelect
              :value="selectedTemplate || null"
              :options="TEMPLATE_OPTIONS.filter((item) => item.value)"
              size="small"
              placeholder="请选择模板"
              aria-label="选择问题模板"
              @update:value="(value: string | null) => onTemplateChange(value || '')"
            />
          </div>

          <div class="issues-create-ssh">
            <div class="issues-create-ssh-title">SSH 信息（自动获取）</div>
            <NFlex v-if="selectedEnvIp" align="center" :size="[14, 6]" wrap class="issues-create-ssh-info">
              <span>IP：<b>{{ selectedEnvIp }}</b></span>
              <span>PORT：<b>{{ sshInfo?.port || 22 }}</b></span>
              <span>USER：<b>{{ sshInfo?.user || 'root' }}</b></span>
              <span>PASSWORD：<b>{{ sshInfo?.password ? '••••••' : '-' }}</b></span>
            </NFlex>
            <div v-else class="issues-create-ssh-empty">请先选择环境</div>
          </div>

          <div v-if="selectedTemplate" class="issues-create-logs">
            <NFlex align="center" justify="space-between" class="issues-create-logs-head">
              <span class="issues-create-logs-title">
                浏览历史日志（该环境所有巡检的 {{ templateLabel }}）
              </span>
              <span class="issues-create-logs-count">共 {{ totalLogs }} 条</span>
            </NFlex>
            <NInput
              v-model:value="searchText"
              size="small"
              clearable
              placeholder="搜索 hostname/操作类型/描述…（回车搜索）"
              aria-label="搜索历史日志"
              class="issues-create-search"
              @keyup.enter="onSearchEnter"
              @clear="clearSearch"
            />
            <NDataTable
              class="issues-log-table"
              :columns="logColumns"
              :data="logs"
              :row-key="(row: InspectionLogRow) => row.id"
              :row-props="logRowProps"
              :loading="loadingLogs"
              :bordered="false"
              :single-line="false"
              size="small"
              :scroll-x="560"
              :max-height="320"
            />
            <NEmpty
              v-if="!loadingLogs && !logs.length"
              :description="!selectedEnvIp ? '请先选择环境' : searchKeyword ? '无匹配日志，换个关键词试试' : `该环境暂无 ${templateLabel} 日志`"
              class="issues-create-logs-empty"
            />
            <NFlex align="center" justify="space-between" class="issues-create-logs-page">
              <span class="issues-create-logs-count">
                第 {{ currentPage }} 页 / 每页 {{ pageSize }} 条
              </span>
              <NPagination
                v-model:page="currentPage"
                :page-size="pageSize"
                :item-count="totalLogs"
                size="small"
                @update:page="() => loadLogs()"
              />
            </NFlex>
          </div>
        </section>

        <section class="issues-create-col" aria-label="Issue 内容">
          <div class="issues-create-field">
            <label class="issues-create-label" for="issue-create-title">Issue 标题</label>
            <NInput
              v-model:value="title"
              size="small"
              id="issue-create-title"
              placeholder="如：[10.84.7.198] 虚拟机迁移失败"
              aria-label="Issue 标题"
            />
          </div>
          <div class="issues-create-field">
            <label class="issues-create-label" for="issue-create-project">目标仓库</label>
            <NSelect
              v-model:value="selectedProject"
              :options="repoOptions"
              size="small"
              filterable
              placeholder="选择目标仓库"
              aria-label="目标仓库"
              :disabled="!repoOptions.length"
            />
          </div>
          <div class="issues-create-field issues-create-preview-wrap">
            <div class="issues-create-label">模板预览</div>
            <pre v-if="renderedMarkdown" class="issues-create-preview">{{ renderedMarkdown }}</pre>
            <NSpin v-else-if="loadingLogs" size="small" />
            <div v-else class="issues-create-preview-empty">
              选好环境、模板和日志后会自动预览
            </div>
          </div>
          <NFlex align="center" justify="space-between" :size="8" class="issues-create-actions">
            <NButton :disabled="submitting" @click="show = false">取消</NButton>
            <NButton type="primary" :loading="submitting" :disabled="!canSubmit" @click="submit">
              提交到 GitLab
            </NButton>
          </NFlex>
        </section>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.issues-create-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 18px;
}
@media (max-width: 820px) {
  .issues-create-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
.issues-create-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.issues-create-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.issues-create-label {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
.issues-create-ssh {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  padding: 10px 12px;
}
.issues-create-ssh-title {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
  margin-bottom: 6px;
}
.issues-create-ssh-info {
  color: var(--text);
  font-size: var(--fs-12, 12px);
}
.issues-create-ssh-empty {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
.issues-create-logs {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.issues-create-logs-head {
  margin-top: 2px;
}
.issues-create-logs-title {
  color: var(--text);
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
}
.issues-create-logs-count {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
.issues-create-logs-empty {
  padding: 16px 0;
}
.issues-create-logs-page {
  min-height: 24px;
}
.issues-create-preview-wrap {
  flex: 1 0 0;
  min-height: 220px;
}
.issues-create-preview {
  margin: 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  color: var(--text);
  font-size: var(--fs-12, 12px);
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: auto;
  flex: 1 0 0;
  max-height: 360px;
}
.issues-create-preview-empty {
  margin: 0;
  padding: 20px;
  text-align: center;
  color: var(--muted);
  font-size: var(--fs-12, 12px);
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  flex: 1 0 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.issues-create-actions {
  margin-top: 4px;
}
</style>
