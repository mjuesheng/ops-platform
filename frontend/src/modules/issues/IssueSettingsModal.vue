<script setup lang="ts">
/**
 * 问题管理设置弹窗（人员 / 仓库 / 责任田）。
 *
 * 数据：GET /api/team/settings 已由页面加载传入；保存 PUT /api/team/settings（仅管理员）。
 * 校验：前端只做空行清理与标签拆分，其余（工号/用户名格式、地址合法性、去重、上限）
 * 统一以后端错误文案为准。
 */
import { computed, h, ref, watch } from 'vue';
import {
  NAlert,
  NButton,
  NDataTable,
  NFlex,
  NInput,
  NModal,
  NSelect,
  NTabPane,
  NTabs,
  useMessage,
  type DataTableColumns,
} from 'naive-ui';
import { saveTeamSettings, type IssueMember, type IssueRepo, type TeamSettings } from '../../api/issues';

interface MemberRow extends IssueMember {
  key: string;
}
interface RepoRow extends IssueRepo {
  key: string;
}
interface ResponsibilityRow {
  key: string;
  l1: string;
  l2: string;
  owner: string;
  repo: string;
  tagsText: string;
}

let rowSeq = 0;
function nextRowKey(): string {
  rowSeq += 1;
  return `row-${rowSeq}`;
}

const show = defineModel<boolean>('show', { default: false });
const props = defineProps<{
  settings: TeamSettings | null;
}>();
const emit = defineEmits<{
  saved: [settings: TeamSettings];
}>();

const message = useMessage();
const canEdit = computed(() => !!props.settings?.canEdit);
const activeTab = ref<'members' | 'repos' | 'responsibility'>('members');
const submitting = ref(false);

const members = ref<MemberRow[]>([]);
const repos = ref<RepoRow[]>([]);
const responsibility = ref<ResponsibilityRow[]>([]);

function parseTags(text: string): string[] {
  const seen = new Set<string>();
  const list: string[] = [];
  for (const part of text.split(/[,，、\s]+/)) {
    const tag = part.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    list.push(tag);
  }
  return list;
}

watch(show, (open) => {
  if (!open) return;
  activeTab.value = 'members';
  const data = props.settings;
  members.value = (data?.members || []).map((item) => ({
    key: nextRowKey(),
    code: item.code,
    name: item.name,
    gitlab_username: item.gitlab_username || '',
  }));
  repos.value = (data?.repos || []).map((item) => ({
    key: nextRowKey(),
    name: item.name,
    project: item.project,
    description: item.description || '',
  }));
  responsibility.value = (data?.responsibility || []).map((item) => ({
    key: nextRowKey(),
    l1: item.l1,
    l2: item.l2,
    owner: item.owner,
    repo: item.repo,
    tagsText: (item.tags || []).join(', '),
  }));
});

function addMember() {
  members.value.push({ key: nextRowKey(), code: '', name: '', gitlab_username: '' });
}
function removeMember(index: number) {
  members.value.splice(index, 1);
}
function addRepo() {
  repos.value.push({ key: nextRowKey(), name: '', project: '', description: '' });
}
function removeRepo(index: number) {
  repos.value.splice(index, 1);
}
function addResponsibility() {
  responsibility.value.push({ key: nextRowKey(), l1: '', l2: '', owner: '', repo: '', tagsText: '' });
}
function removeResponsibility(index: number) {
  responsibility.value.splice(index, 1);
}
function memberRowKey(row: MemberRow): string {
  return row.key;
}
function repoRowKey(row: RepoRow): string {
  return row.key;
}
function responsibilityRowKey(row: ResponsibilityRow): string {
  return row.key;
}

const memberColumns = computed<DataTableColumns<MemberRow>>(() => [
  {
    title: '工号',
    key: 'code',
    width: 130,
    render: (row) =>
      h(NInput, {
        value: row.code,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '工号',
        'aria-label': '工号',
        'onUpdate:value': (value: string) => {
          row.code = value;
        },
      }),
  },
  {
    title: '姓名',
    key: 'name',
    width: 150,
    render: (row) =>
      h(NInput, {
        value: row.name,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '姓名',
        'aria-label': '姓名',
        'onUpdate:value': (value: string) => {
          row.name = value;
        },
      }),
  },
  {
    title: 'GitLab 用户名',
    key: 'gitlab_username',
    minWidth: 190,
    render: (row) =>
      h(NInput, {
        value: row.gitlab_username,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: 'GitLab 用户名（可选）',
        'aria-label': 'GitLab 用户名',
        'onUpdate:value': (value: string) => {
          row.gitlab_username = value;
        },
      }),
  },
  {
    title: '操作',
    key: 'actions',
    width: 76,
    align: 'center',
    render: (_row, index) =>
      h(
        NButton,
        {
          size: 'small',
          text: true,
          type: 'error',
          disabled: !canEdit.value,
          onClick: () => removeMember(index),
        },
        { default: () => '删除' },
      ),
  },
]);

const repoColumns = computed<DataTableColumns<RepoRow>>(() => [
  {
    title: '仓库名称',
    key: 'name',
    width: 160,
    render: (row) =>
      h(NInput, {
        value: row.name,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '如 VT-issue',
        'aria-label': '仓库名称',
        'onUpdate:value': (value: string) => {
          row.name = value;
        },
      }),
  },
  {
    title: '项目地址',
    key: 'project',
    minWidth: 280,
    render: (row) =>
      h(NInput, {
        value: row.project,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: 'http(s)://<域名>/<命名空间>/<仓库>',
        'aria-label': '项目地址',
        'onUpdate:value': (value: string) => {
          row.project = value;
        },
      }),
  },
  {
    title: '描述',
    key: 'description',
    minWidth: 160,
    render: (row) =>
      h(NInput, {
        value: row.description,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '描述（可选）',
        'aria-label': '仓库描述',
        'onUpdate:value': (value: string) => {
          row.description = value;
        },
      }),
  },
  {
    title: '操作',
    key: 'actions',
    width: 76,
    align: 'center',
    render: (_row, index) =>
      h(
        NButton,
        {
          size: 'small',
          text: true,
          type: 'error',
          disabled: !canEdit.value,
          onClick: () => removeRepo(index),
        },
        { default: () => '删除' },
      ),
  },
]);

const repoOptions = computed(() =>
  repos.value
    .map((repo) => {
      const project = repo.project.trim();
      if (!project) return null;
      return { label: repo.name ? `${repo.name}（${project}）` : project, value: project };
    })
    .filter((item): item is { label: string; value: string } => item !== null),
);

const responsibilityColumns = computed<DataTableColumns<ResponsibilityRow>>(() => [
  {
    title: '一级团队',
    key: 'l1',
    width: 130,
    render: (row) =>
      h(NInput, {
        value: row.l1,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '一级团队',
        'aria-label': '一级团队',
        'onUpdate:value': (value: string) => {
          row.l1 = value;
        },
      }),
  },
  {
    title: '二级团队',
    key: 'l2',
    width: 130,
    render: (row) =>
      h(NInput, {
        value: row.l2,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '二级团队',
        'aria-label': '二级团队',
        'onUpdate:value': (value: string) => {
          row.l2 = value;
        },
      }),
  },
  {
    title: '责任人',
    key: 'owner',
    width: 120,
    render: (row) =>
      h(NInput, {
        value: row.owner,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '责任人',
        'aria-label': '责任人',
        'onUpdate:value': (value: string) => {
          row.owner = value;
        },
      }),
  },
  {
    title: '仓库',
    key: 'repo',
    minWidth: 200,
    render: (row) =>
      h(NSelect, {
        value: row.repo || null,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '选择仓库',
        options: repoOptions.value,
        'aria-label': '责任田仓库',
        'onUpdate:value': (value: string | null) => {
          row.repo = value || '';
        },
      }),
  },
  {
    title: '标签',
    key: 'tags',
    minWidth: 200,
    render: (row) =>
      h(NInput, {
        value: row.tagsText,
        size: 'small',
        disabled: !canEdit.value,
        placeholder: '多个标签用逗号分隔',
        'aria-label': '标签',
        'onUpdate:value': (value: string) => {
          row.tagsText = value;
        },
      }),
  },
  {
    title: '操作',
    key: 'actions',
    width: 76,
    align: 'center',
    render: (_row, index) =>
      h(
        NButton,
        {
          size: 'small',
          text: true,
          type: 'error',
          disabled: !canEdit.value,
          onClick: () => removeResponsibility(index),
        },
        { default: () => '删除' },
      ),
  },
]);

async function submit() {
  if (!canEdit.value || submitting.value) return;
  submitting.value = true;
  try {
    const payload = {
      members: members.value.map((item) => ({
        code: item.code.trim(),
        name: item.name.trim(),
        gitlab_username: item.gitlab_username.trim(),
      })),
      repos: repos.value.map((item) => ({
        name: item.name.trim(),
        project: item.project.trim(),
        description: item.description.trim(),
      })),
      responsibility: responsibility.value.map((item) => ({
        l1: item.l1.trim(),
        l2: item.l2.trim(),
        owner: item.owner.trim(),
        repo: item.repo.trim(),
        tags: parseTags(item.tagsText),
      })),
    };
    const saved = await saveTeamSettings(payload);
    message.success('问题管理设置已保存');
    emit('saved', saved);
    show.value = false;
  } catch (err) {
    message.error(err instanceof Error ? err.message : '保存问题管理设置失败');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    title="问题管理设置"
    style="width: 900px; max-width: calc(100vw - 32px)"
    :mask-closable="false"
  >
    <div id="issue-settings-modal" class="issues-settings-body">
      <NAlert v-if="!canEdit" type="warning" :show-icon="true" class="issues-settings-alert">
        只有管理员可以修改人员和仓库配置，当前为只读视图。
      </NAlert>
      <NTabs v-model:value="activeTab" type="line" animated>
        <NTabPane name="members" :tab="`人员（${members.length}）`">
          <NFlex align="center" justify="space-between" class="issues-settings-toolbar">
            <span class="issues-settings-hint">
              工号、姓名必填；GitLab 用户名用于把 issue 归属到成员（可选）
            </span>
            <NButton v-if="canEdit" size="small" type="primary" @click="addMember">添加人员</NButton>
          </NFlex>
          <NDataTable
            :columns="memberColumns"
            :data="members"
            :row-key="memberRowKey"
            :bordered="false"
            :single-line="false"
            size="small"
            :scroll-x="560"
            :max-height="320"
          />
        </NTabPane>

        <NTabPane name="repos" :tab="`仓库（${repos.length}）`">
          <NFlex align="center" justify="space-between" class="issues-settings-toolbar">
            <span class="issues-settings-hint">
              项目地址需为 http(s) 项目地址；issue 仓库会按域名复用已保存的 GitLab Token
            </span>
            <NButton v-if="canEdit" size="small" type="primary" @click="addRepo">添加仓库</NButton>
          </NFlex>
          <NDataTable
            :columns="repoColumns"
            :data="repos"
            :row-key="repoRowKey"
            :bordered="false"
            :single-line="false"
            size="small"
            :scroll-x="700"
            :max-height="320"
          />
        </NTabPane>

        <NTabPane name="responsibility" :tab="`责任田（${responsibility.length}）`">
          <NFlex align="center" justify="space-between" class="issues-settings-toolbar">
            <span class="issues-settings-hint">
              一级/二级团队与责任人必填；仓库需在「仓库」页签已配置；标签用于按组件归属
            </span>
            <NButton v-if="canEdit" size="small" type="primary" @click="addResponsibility">
              添加责任田
            </NButton>
          </NFlex>
          <NDataTable
            :columns="responsibilityColumns"
            :data="responsibility"
            :row-key="responsibilityRowKey"
            :bordered="false"
            :single-line="false"
            size="small"
            :scroll-x="860"
            :max-height="320"
          />
        </NTabPane>
      </NTabs>

      <NFlex align="center" justify="end" :size="8" class="issues-settings-actions">
        <NButton :disabled="submitting" @click="show = false">取消</NButton>
        <NButton type="primary" :loading="submitting" :disabled="!canEdit" @click="submit">保存</NButton>
      </NFlex>
    </div>
  </NModal>
</template>

<style scoped>
.issues-settings-alert {
  margin-bottom: 12px;
}
.issues-settings-toolbar {
  margin-bottom: 10px;
}
.issues-settings-hint {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
  line-height: 1.5;
}
.issues-settings-actions {
  margin-top: 16px;
}
</style>
