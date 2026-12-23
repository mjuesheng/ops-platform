<script setup lang="ts">
/**
 * 仓库视图：实时拉取单个 GitLab 仓库的 issue（问题管理 · 仓库视图）。
 *
 * 数据：GET /api/gitlab/issues?project=，列表来自仓库配置（/api/team/settings 的 repos）。
 * Token：先按仓库域名取服务端已保存的凭据（独立于表单，不含明文回传），
 *        取不到时由后端按 YAML token 尝试；仍失败则展示后端 skipped 提示。
 * 交互：切换仓库即拉取；「重新拉取」强制刷新；查看跳 GitLab；同步抛出事件。
 */
import { computed, ref, watch } from 'vue';
import { NAlert, NButton, NEmpty, NFlex, NSelect, NTag } from 'naive-ui';
import IssueTable from './IssueTable.vue';
import { getRepoIssues, resolveIssueGitlabToken, type IssueRepo } from '../../api/issues';
import { repoIssueToRow, type IssueRow } from './issueModel';

const props = defineProps<{
  repos: IssueRepo[];
  baseUrl?: string;
}>();

const emit = defineEmits<{
  view: [row: IssueRow];
  sync: [row: IssueRow];
}>();

const selectedProject = ref<string>('');
const rows = ref<IssueRow[]>([]);
const loading = ref(false);
const error = ref('');
const skipped = ref('');
const total = ref(0);
let requestSeq = 0;

const repoOptions = computed(() =>
  props.repos.map((repo) => ({
    label: repo.name ? `${repo.name}（${repo.project}）` : repo.project,
    value: repo.project,
  })),
);

const selectedRepo = computed(() => props.repos.find((repo) => repo.project === selectedProject.value) || null);

watch(
  () => props.repos,
  (repos) => {
    if (!repos.some((repo) => repo.project === selectedProject.value)) {
      selectedProject.value = repos[0]?.project || '';
    }
  },
  { immediate: true },
);

watch(selectedProject, (project) => {
  if (project) void loadRepoIssues(project);
  else {
    rows.value = [];
    total.value = 0;
    error.value = '';
    skipped.value = '';
  }
});

async function resolveToken(project: string): Promise<string | undefined> {
  const base = project.startsWith('http') ? project : props.baseUrl || '';
  if (!base) return undefined;
  return (await resolveIssueGitlabToken(base)) || undefined;
}

async function loadRepoIssues(project: string) {
  const seq = ++requestSeq;
  loading.value = true;
  error.value = '';
  skipped.value = '';
  try {
    const token = await resolveToken(project);
    if (seq !== requestSeq) return;
    const result = await getRepoIssues(project, { token });
    if (seq !== requestSeq) return;
    const repo = props.repos.find((item) => item.project === project);
    rows.value = result.data.map((issue) =>
      repoIssueToRow(issue, repo?.name || '', repo?.project || project),
    );
    total.value = result.total ?? rows.value.length;
    skipped.value = result.skipped || '';
  } catch (e) {
    if (seq !== requestSeq) return;
    rows.value = [];
    total.value = 0;
    error.value = e instanceof Error ? e.message : '拉取仓库问题失败';
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

function reload() {
  if (selectedProject.value) void loadRepoIssues(selectedProject.value);
}
</script>

<template>
  <div class="issues-repo-view">
    <NFlex class="issues-repo-toolbar" align="center" justify="space-between" :size="[8, 10]" wrap>
      <NFlex align="center" :size="8" wrap>
        <NSelect
          v-model:value="selectedProject"
          :options="repoOptions"
          size="small"
          placeholder="选择仓库"
          class="issues-repo-select"
          aria-label="选择仓库"
          :disabled="!repos.length"
        />
        <NButton size="small" :loading="loading" :disabled="!selectedProject" @click="reload">重新拉取</NButton>
        <span class="issues-repo-count">
          {{ selectedRepo?.description || '实时读取 GitLab，不写入本地待同步数据' }}
        </span>
      </NFlex>
      <NTag v-if="selectedProject" size="small" :bordered="false" type="info">
        共 {{ total }} 条
      </NTag>
    </NFlex>

    <NAlert v-if="error" type="error" :show-icon="true" class="issues-repo-alert">
      {{ error }}
    </NAlert>
    <NAlert v-else-if="skipped" type="warning" :show-icon="true" class="issues-repo-alert">
      当前仓库拉取被跳过：{{ skipped }}
    </NAlert>
    <NEmpty v-else-if="!repos.length" description="还没有配置 issue 仓库，请先到「问题管理设置」添加仓库" class="issues-repo-empty" />

    <IssueTable
      v-else
      :rows="rows"
      :loading="loading"
      :empty-text="selectedProject ? '该仓库暂无 Issue' : '请先选择仓库'"
      :show-repo="false"
      @view="(row: IssueRow) => emit('view', row)"
      @sync="(row: IssueRow) => emit('sync', row)"
    />
  </div>
</template>

<style scoped>
.issues-repo-toolbar {
  margin-bottom: 12px;
}
.issues-repo-select {
  width: 320px;
  max-width: 100%;
}
.issues-repo-count {
  font-size: var(--fs-12, 12px);
  color: var(--muted);
}
.issues-repo-alert {
  margin-bottom: 12px;
}
.issues-repo-empty {
  padding: 40px 0;
}
</style>
