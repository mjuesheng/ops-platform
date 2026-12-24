<script setup lang="ts">
/**
 * 问题管理设置弹窗（人员 / 仓库 / 责任田）。
 *
 * 数据：GET /api/team/settings 已由页面加载传入；保存 PUT /api/team/settings（不限制管理员，任何登录用户可改）。
 * 校验：前端只做空行清理与标签拆分，其余（工号/用户名格式、地址合法性、去重、上限）
 * 统一以后端错误文案为准。
 * 责任田：第一行编辑一级/二级团队、责任人与仓库（仓库地址尽量完整展示），第二行用标签展示匹配标签，
 * 支持新增（回车或「添加」）、点击改名（回车/失焦保存、Esc 放弃）与移除。
 */
import { computed, h, ref, watch } from 'vue';
import {
  NButton,
  NDataTable,
  NFlex,
  NInput,
  NModal,
  NSelect,
  NTabPane,
  NTabs,
  NTag,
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
  tags: string[];
  tagInput: string;
}
interface TagEditState {
  rowKey: string;
  index: number;
  value: string;
}

const TAG_MAX_LENGTH = 32;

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
const activeTab = ref<'members' | 'repos' | 'responsibility'>('members');
const submitting = ref(false);

const members = ref<MemberRow[]>([]);
const repos = ref<RepoRow[]>([]);
const responsibility = ref<ResponsibilityRow[]>([]);
const editingTag = ref<TagEditState | null>(null);

watch(show, (open) => {
  if (!open) return;
  activeTab.value = 'members';
  editingTag.value = null;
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
    tags: [...(item.tags || [])],
    tagInput: '',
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
  responsibility.value.push({
    key: nextRowKey(), l1: '', l2: '', owner: '', repo: '', tags: [], tagInput: '',
  });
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

// ==================== 责任田标签编辑 ====================

function tagKeyOf(text: string): string {
  return text.trim().toLowerCase();
}

function hasTag(row: ResponsibilityRow, text: string, exceptIndex = -1): boolean {
  const key = tagKeyOf(text);
  return row.tags.some((tag, index) => index !== exceptIndex && tagKeyOf(tag) === key);
}

function addTag(row: ResponsibilityRow) {
  const text = row.tagInput.trim();
  if (!text) return;
  if (text.length > TAG_MAX_LENGTH) {
    message.warning(`标签过长（最多 ${TAG_MAX_LENGTH} 个字符）`);
    return;
  }
  if (hasTag(row, text)) {
    message.warning('标签已存在');
    row.tagInput = '';
    return;
  }
  row.tags.push(text);
  row.tagInput = '';
}

function isEditingTag(row: ResponsibilityRow, index: number): boolean {
  const edit = editingTag.value;
  return !!edit && edit.rowKey === row.key && edit.index === index;
}

function startEditTag(row: ResponsibilityRow, index: number) {
  editingTag.value = { rowKey: row.key, index, value: row.tags[index] || '' };
}

function onEditingTagInput(value: string) {
  if (editingTag.value) editingTag.value.value = value;
}

function commitEditTag(row: ResponsibilityRow) {
  const edit = editingTag.value;
  if (!edit) return;
  const text = edit.value.trim();
  if (!text) {
    // 清空视为放弃修改，保留原标签
    editingTag.value = null;
    return;
  }
  if (text.length > TAG_MAX_LENGTH) {
    message.warning(`标签过长（最多 ${TAG_MAX_LENGTH} 个字符）`);
    return;
  }
  if (hasTag(row, text, edit.index)) {
    message.warning('标签已存在');
    return;
  }
  row.tags[edit.index] = text;
  editingTag.value = null;
}

function cancelEditTag() {
  editingTag.value = null;
}

function onEditingTagBlur(row: ResponsibilityRow, index: number) {
  if (isEditingTag(row, index)) commitEditTag(row);
}

function removeTag(row: ResponsibilityRow, index: number) {
  if (editingTag.value?.rowKey === row.key) editingTag.value = null;
  row.tags.splice(index, 1);
}

function selectRepo(row: ResponsibilityRow, value: string | null) {
  row.repo = value || '';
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
    minWidth: 340,
    render: (row) =>
      h(NInput, {
        value: row.project,
        size: 'small',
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
    minWidth: 140,
    render: (row) =>
      h(NInput, {
        value: row.description,
        size: 'small',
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

async function submit() {
  if (submitting.value) return;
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
      responsibility: responsibility.value.map((item) => {
        const tags = item.tags.map((tag) => tag.trim()).filter(Boolean);
        // 输入框里已输入但没回车的标签，保存时一并提交，避免丢内容
        const pending = item.tagInput.trim();
        if (pending && !tags.some((tag) => tagKeyOf(tag) === tagKeyOf(pending))) tags.push(pending);
        return {
          l1: item.l1.trim(),
          l2: item.l2.trim(),
          owner: item.owner.trim(),
          repo: item.repo.trim(),
          tags,
        };
      }),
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
    style="width: 1040px; max-width: calc(100vw - 32px)"
    :mask-closable="false"
  >
    <div id="issue-settings-modal" class="issues-settings-body">
      <NTabs v-model:value="activeTab" type="line" animated>
        <NTabPane name="members" :tab="`人员（${members.length}）`">
          <NFlex align="center" justify="space-between" class="issues-settings-toolbar">
            <span class="issues-settings-hint">
              工号、姓名必填；GitLab 用户名用于把 issue 归属到成员（可选）
            </span>
            <NButton size="small" type="primary" @click="addMember">添加人员</NButton>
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
            <NButton size="small" type="primary" @click="addRepo">添加仓库</NButton>
          </NFlex>
          <NDataTable
            :columns="repoColumns"
            :data="repos"
            :row-key="repoRowKey"
            :bordered="false"
            :single-line="false"
            size="small"
            :scroll-x="760"
            :max-height="320"
          />
        </NTabPane>

        <NTabPane name="responsibility" :tab="`责任田（${responsibility.length}）`">
          <NFlex align="center" justify="space-between" class="issues-settings-toolbar">
            <span class="issues-settings-hint">
              一级/二级团队与责任人必填；仓库需在「仓库」页签已配置；标签用于按组件归属，点击标签可修改
            </span>
            <NButton size="small" type="primary" @click="addResponsibility">
              添加责任田
            </NButton>
          </NFlex>
          <div v-if="!responsibility.length" class="issues-settings-hint issues-resp-empty">
            暂无责任田，点击「添加责任田」新增
          </div>
          <div v-else class="issues-resp-list">
            <div
              v-for="(row, rowIndex) in responsibility"
              :key="row.key"
              class="issues-resp-row"
              :data-resp-key="row.key"
            >
              <NFlex align="center" :size="8" class="issues-resp-main">
                <NInput
                  v-model:value="row.l1"
                  size="small"
                  class="issues-resp-team"
                  placeholder="一级团队"
                  aria-label="一级团队"
                />
                <NInput
                  v-model:value="row.l2"
                  size="small"
                  class="issues-resp-team"
                  placeholder="二级团队"
                  aria-label="二级团队"
                />
                <NInput
                  v-model:value="row.owner"
                  size="small"
                  class="issues-resp-owner"
                  placeholder="责任人"
                  aria-label="责任人"
                />
                <NSelect
                  :value="row.repo || null"
                  size="small"
                  class="issues-resp-repo"
                  placeholder="选择仓库（不指定则按标签匹配）"
                  :options="repoOptions"
                  aria-label="责任田仓库"
                  :title="row.repo || undefined"
                  @update:value="(value: string | null) => selectRepo(row, value)"
                />
                <NButton
                  size="small"
                  text
                  type="error"
                  class="issues-resp-del"
                  @click="removeResponsibility(rowIndex)"
                >
                  删除
                </NButton>
              </NFlex>
              <div class="issues-resp-tags-line">
                <span class="issues-resp-tags-label">匹配标签</span>
                <div class="issues-resp-tags">
                  <template v-for="(tag, tagIndex) in row.tags" :key="tag">
                    <NInput
                      v-if="isEditingTag(row, tagIndex)"
                      size="tiny"
                      class="issues-resp-tag-edit"
                      :value="editingTag?.value || ''"
                      :autofocus="true"
                      placeholder="标签内容"
                      aria-label="修改标签"
                      @update:value="onEditingTagInput"
                      @keyup.enter="commitEditTag(row)"
                      @keyup.esc="cancelEditTag"
                      @blur="onEditingTagBlur(row, tagIndex)"
                    />
                    <NTag
                      v-else
                      size="small"
                      :bordered="false"
                      closable
                      class="issues-resp-tag"
                      title="点击修改标签"
                      :aria-label="`标签 ${tag}`"
                      @click="startEditTag(row, tagIndex)"
                      @close="removeTag(row, tagIndex)"
                    >
                      {{ tag }}
                    </NTag>
                  </template>
                  <NInput
                    v-model:value="row.tagInput"
                    size="small"
                    class="issues-resp-tag-add"
                    placeholder="输入标签后回车添加"
                    aria-label="添加责任田标签"
                    @keyup.enter="addTag(row)"
                  />
                  <NButton size="tiny" class="issues-resp-tag-btn" @click="addTag(row)">添加</NButton>
                </div>
              </div>
            </div>
          </div>
        </NTabPane>
      </NTabs>

      <NFlex align="center" justify="end" :size="8" class="issues-settings-actions">
        <NButton :disabled="submitting" @click="show = false">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="submit">保存</NButton>
      </NFlex>
    </div>
  </NModal>
</template>

<style scoped>
.issues-settings-toolbar {
  margin-bottom: 10px;
}
.issues-settings-hint {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
  line-height: 1.5;
}
.issues-resp-empty {
  padding: 12px 0;
}
.issues-resp-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 320px;
  overflow-y: auto;
}
.issues-resp-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}
.issues-resp-main {
  width: 100%;
}
.issues-resp-team {
  flex: 0 0 120px;
  width: 120px;
}
.issues-resp-owner {
  flex: 0 0 120px;
  width: 120px;
}
.issues-resp-repo {
  flex: 1 1 320px;
  min-width: 0;
}
.issues-resp-del {
  flex: 0 0 auto;
}
.issues-resp-tags-line {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
}
.issues-resp-tags-label {
  flex: 0 0 auto;
  padding-top: 3px;
  color: var(--muted);
  font-size: var(--fs-12, 12px);
  line-height: 1.5;
}
.issues-resp-tags {
  display: flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.issues-resp-tag {
  cursor: pointer;
}
.issues-resp-tag-edit {
  width: 120px;
}
.issues-resp-tag-add {
  width: 180px;
}
.issues-settings-actions {
  margin-top: 16px;
}
</style>
