<script setup lang="ts">
/**
 * 问题管理页面（仅 HCI&SCP 产品可用）。
 *
 * 布局：头部操作（刷新 / 问题管理设置 / 同步 GitLab / 提交 Issue）+ 三个视图页签：
 *  - 概览：人员周提交趋势（置顶突出）、团队提交统计卡片、最近提交列表；
 *  - 团队列表：按创建人/仓库分组，支持筛选与分页；
 *  - 仓库视图：按仓库直接拉取 GitLab issue。
 * 数据：GET /api/team/issues、GET /api/team/settings、GET /api/issues/sync-config、GET /api/gitlab/config；
 *       写操作走各弹窗组件（IssueSettingsModal / IssueSyncModal / IssueCreateModal / IssueSyncToRepoModal）。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NAlert, NButton, NCard, NFlex, NSpin, NTabPane, NTabs, useMessage } from 'naive-ui';
import { CloudDownload, Plus, RefreshCw, Settings } from 'lucide-vue-next';
import AuthorWeekTrend from './AuthorWeekTrend.vue';
import IssueCreateModal from './IssueCreateModal.vue';
import IssueSettingsModal from './IssueSettingsModal.vue';
import IssueStatsCards from './IssueStatsCards.vue';
import IssueSyncModal from './IssueSyncModal.vue';
import IssueSyncToRepoModal from './IssueSyncToRepoModal.vue';
import IssueTable from './IssueTable.vue';
import RepoIssuesView from './RepoIssuesView.vue';
import TeamIssuesView from './TeamIssuesView.vue';
import {
  getIssueSyncConfig,
  getTeamIssueDetail,
  getTeamIssues,
  getTeamSettings,
  type IssueSyncConfig,
  type TeamIssue,
  type TeamSettings,
} from '../../api/issues';
import { sortRowsByCreatedDesc, teamIssueToRow, type IssueRow } from './issueModel';

const ISSUE_PRODUCT = 'hci';

const message = useMessage();
const productCode = ref(String(window.PlatformProduct?.current() || 'hci').toLowerCase());
const supported = computed(() => productCode.value === ISSUE_PRODUCT);

const tab = ref<'overview' | 'team' | 'repo'>('overview');
const issues = shallowRef<TeamIssue[]>([]);
const loading = ref(false);
const error = ref('');
const teamSource = ref('');
const teamWarning = ref('');

const settings = ref<TeamSettings | null>(null);
const syncConfig = ref<IssueSyncConfig | null>(null);

const settingsOpen = ref(false);
const syncOpen = ref(false);
const createOpen = ref(false);
const syncToRepoOpen = ref(false);
const syncSource = ref<IssueRow | null>(null);

let alive = true;
let listSeq = 0;
let settingsSeq = 0;
let syncConfigSeq = 0;

const teamRows = computed(() => issues.value.map(teamIssueToRow));
const recentRows = computed(() => sortRowsByCreatedDesc(teamRows.value).slice(0, 8));
const memberCount = computed(() => settings.value?.members?.length || 0);
const repoCount = computed(() => settings.value?.repos?.length || 0);

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

async function loadIssues() {
  if (!supported.value) return;
  const seq = ++listSeq;
  loading.value = true;
  error.value = '';
  try {
    const result = await getTeamIssues();
    if (!alive || seq !== listSeq) return;
    issues.value = result.data || [];
    teamSource.value = result.source || '';
    teamWarning.value = result.warning || '';
  } catch (err) {
    if (!alive || seq !== listSeq) return;
    error.value = errorText(err, '加载问题列表失败');
  } finally {
    if (alive && seq === listSeq) loading.value = false;
  }
}

async function loadSettings() {
  if (!supported.value) return;
  const seq = ++settingsSeq;
  try {
    const result = await getTeamSettings();
    if (!alive || seq !== settingsSeq) return;
    settings.value = result;
  } catch (err) {
    if (!alive || seq !== settingsSeq) return;
    message.error(errorText(err, '读取问题管理设置失败'));
  }
}

async function loadSyncConfig() {
  if (!supported.value) return;
  const seq = ++syncConfigSeq;
  try {
    const result = await getIssueSyncConfig();
    if (!alive || seq !== syncConfigSeq) return;
    syncConfig.value = result;
  } catch (err) {
    if (!alive || seq !== syncConfigSeq) return;
    message.error(errorText(err, '读取同步配置失败'));
  }
}

async function reloadAll() {
  await Promise.all([loadIssues(), loadSettings(), loadSyncConfig()]);
}

async function openSettings() {
  if (!settings.value) {
    await loadSettings();
    if (!settings.value) return;
  }
  settingsOpen.value = true;
}

/** 展开行按需取描述（列表接口 lean 模式不带 description） */
async function loadIssueDescription(row: IssueRow): Promise<string> {
  const result = await getTeamIssueDetail(row.repoName, row.iid);
  return result.description || '';
}

function openRow(row: IssueRow) {
  if (!row.webUrl) return;
  window.open(row.webUrl, '_blank', 'noopener');
}

let syncSourceSeq = 0;

/** 列表接口 lean 模式不带正文，打开同步弹窗前按需补齐描述 */
async function openSyncToRepo(row: IssueRow) {
  const seq = ++syncSourceSeq;
  const source = row.description
    ? row
    : { ...row, description: await loadIssueDescription(row).catch(() => '') };
  if (seq !== syncSourceSeq) return;
  syncSource.value = source;
  syncToRepoOpen.value = true;
}

async function onSettingsSaved(saved: TeamSettings) {
  settings.value = saved;
  await Promise.all([loadSettings(), loadIssues()]);
}

async function onSynced() {
  await Promise.all([loadIssues(), loadSyncConfig()]);
}

async function onCreated() {
  await Promise.all([loadIssues(), loadSyncConfig()]);
}

function onCrossSynced() {
  void loadIssues();
}

onMounted(() => {
  if (!supported.value) return;
  void reloadAll();
});

onBeforeUnmount(() => {
  alive = false;
  listSeq++;
  settingsSeq++;
  syncConfigSeq++;
  syncSourceSeq++;
});
</script>

<template>
  <article id="page-issues" class="business-page issues-page" aria-labelledby="issues-title">
    <header class="header issues-head">
      <div>
        <h1 id="issues-title">问题管理</h1>
        <p class="sub">团队成员 GitLab issue 聚合、人员周提交趋势与提交流程</p>
      </div>
      <NFlex v-if="supported" :size="8" wrap>
        <NButton size="small" :loading="loading" @click="reloadAll">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
        <NButton size="small" @click="openSettings">
          <template #icon><Settings :size="14" aria-hidden="true" /></template>
          问题管理设置
        </NButton>
        <NButton size="small" @click="syncOpen = true">
          <template #icon><CloudDownload :size="14" aria-hidden="true" /></template>
          同步 GitLab
        </NButton>
        <NButton size="small" type="primary" @click="createOpen = true">
          <template #icon><Plus :size="14" aria-hidden="true" /></template>
          提交 Issue
        </NButton>
      </NFlex>
    </header>

    <NAlert v-if="!supported" type="warning" title="当前产品不支持问题管理" :show-icon="true">
      问题管理仅支持 HCI&SCP 产品，请切换产品后查看。
    </NAlert>

    <template v-else>
      <NAlert v-if="teamWarning" type="warning" class="issues-alert">{{ teamWarning }}</NAlert>
      <NAlert v-if="error" type="error" title="加载问题列表失败" class="issues-alert" :show-icon="true">
        <div class="issues-error-line">
          <span>{{ error }}</span>
          <NButton size="small" @click="loadIssues">重试</NButton>
        </div>
      </NAlert>

      <NTabs v-model:value="tab" type="line" class="issues-tabs">
        <NTabPane name="overview" tab="概览" display-directive="show:lazy">
          <div class="issues-overview">
            <div class="issues-overview-block">
              <AuthorWeekTrend :issues="issues" />
            </div>
            <div v-if="loading && !issues.length" class="issues-loading">
              <NSpin size="small" />
              <span>正在加载问题数据…</span>
            </div>
            <div class="issues-overview-block">
              <IssueStatsCards
                :issues="issues"
                :member-count="memberCount"
                :repo-count="repoCount"
                :last-sync-at="syncConfig?.last_sync_at || null"
                :last-sync-status="syncConfig?.last_sync_status || null"
              />
            </div>
            <NCard size="small" title="最近提交" class="issues-recent">
              <IssueTable
                :rows="recentRows"
                :loading="loading"
                empty-text="暂无团队成员的 issue"
                :load-description="loadIssueDescription"
                @view="openRow"
                @sync="openSyncToRepo"
              />
            </NCard>
          </div>
        </NTabPane>

        <NTabPane name="team" tab="团队列表" display-directive="show:lazy">
          <TeamIssuesView
            :rows="teamRows"
            :loading="loading"
            :source="teamSource"
            :warning="teamWarning"
            :load-description="loadIssueDescription"
            @view="openRow"
            @sync="openSyncToRepo"
            @refresh="loadIssues"
            @open-settings="openSettings"
          />
        </NTabPane>

        <NTabPane name="repo" tab="仓库视图" display-directive="show:lazy">
          <RepoIssuesView
            :repos="settings?.repos || []"
            @view="openRow"
            @sync="openSyncToRepo"
          />
        </NTabPane>
      </NTabs>

      <IssueSettingsModal v-model:show="settingsOpen" :settings="settings" @saved="onSettingsSaved" />
      <IssueSyncModal v-model:show="syncOpen" :sync-config="syncConfig" @synced="onSynced" />
      <IssueCreateModal v-model:show="createOpen" @created="onCreated" />
      <IssueSyncToRepoModal v-model:show="syncToRepoOpen" :source="syncSource" @synced="onCrossSynced" />
    </template>
  </article>
</template>

<style scoped>
.issues-page {
  padding: 21px 26px;
}
.issues-head {
  flex: none;
  align-items: center;
  gap: 10px 18px;
  margin: 0 0 24px;
  padding: 0;
  border-bottom: 0;
}
.issues-head h1 {
  margin: 0;
}
.issues-head p {
  margin-top: 4px;
  line-height: 1.5;
  color: var(--muted);
}
.issues-alert {
  margin-bottom: 12px;
}
.issues-error-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.issues-overview {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.issues-overview-block {
  min-width: 0;
}
.issues-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
.issues-recent :deep(.n-card__content) {
  padding: 0;
}
@media (max-width: 820px) {
  .issues-page {
    padding: 14px;
  }
}
</style>

<style>
/* naive-ui 暗色主题把输入控件边框设为透明（1px solid #0000），与 --surface-solid 同底色时
   输入框边框不可见；问题管理页面及其弹窗内统一恢复可见边框（与设置页、环境页做法一致）。 */
#page-issues :is(.n-input, .n-input-number, .n-base-selection),
#issue-settings-modal :is(.n-input, .n-input-number, .n-base-selection),
#issue-create-modal :is(.n-input, .n-input-number, .n-base-selection),
#issue-sync-modal :is(.n-input, .n-input-number, .n-base-selection),
#issue-sync-to-repo-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}

:root:not([data-theme='light']) #page-issues :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #issue-settings-modal :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #issue-create-modal :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #issue-sync-modal :is(.n-input, .n-input-number, .n-base-selection),
:root:not([data-theme='light']) #issue-sync-to-repo-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
