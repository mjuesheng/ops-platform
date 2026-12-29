<!--
  草稿卡片（旧 tcRenderDraftPane / tcRenderQueuedDrafts / tcRenderFailedDrafts /
  tcBeginEditArtifact / tcBindAssigneeCombo / tcSaveArtifactEdit 2482–2736、5426–5687、5822–5868 行）。
  职责：展示 issue / 经验草稿正文、操作标签、修改点、元信息；提供勾选（审核面板）、
        原地编辑（标题/标签/仓库/指派人/正文）、失败草稿重试提交。
  数据来源：props.art 为异常产物；GET /api/ops/gitlab/config、GET /api/testclaw/gitlab/users、
           PATCH /api/testclaw/artifacts/:id、POST /api/testclaw/artifacts/:id/submit。
  口径：文案、默认指派人带入、校验与保存提示与旧实现一致；成功后 emit refresh 让上层重载。
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef } from 'vue';
import { tcRequest } from '../../api/testclaw';
import { asRec, asRecArray, asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import { tcAnomalyBrief } from './testclawDetailModel';
import {
  tcAssigneeRepo,
  tcArtifactEditInitial,
  tcArtifactEditPatch,
  tcDraftChangePoints,
  tcDraftContent,
  tcDraftMetaText,
  tcDraftOperation,
  tcDraftOperationLabel,
  tcDraftSourceResultId,
  tcGitlabConfigFrom,
  tcRepoChangeAssignee,
} from './testclawReviewModel';
import type { TcArtifactForm, TcGitlabConfig } from './testclawReviewModel';

const props = withDefaults(defineProps<{
  item: TcRec;
  art: TcRec;
  resultId: string | number;
  label: string;
  selectable?: boolean;
  checked?: boolean;
  failed?: boolean;
}>(), {
  selectable: false,
  checked: false,
  failed: false,
});

const emit = defineEmits<{
  (e: 'toggle', kind: string): void;
  (e: 'refresh'): void;
}>();

interface AssigneeItem {
  name: string;
  sub: string;
}

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------- 展示 ----------
const content = computed(() => tcDraftContent(props.art));
const isIssue = computed<boolean>(() => props.art.kind === 'issue');
const opKind = computed<'create' | 'update'>(() => tcDraftOperation(props.art));
const opLabel = computed<string>(() => tcDraftOperationLabel(props.art));
const points = computed(() => tcDraftChangePoints(props.art));
const metaText = computed<string>(() => tcDraftMetaText(props.art));
const sourceHref = computed<string>(() => {
  const rid = tcDraftSourceResultId(props.resultId);
  return rid ? `/#testclaw-detail?id=${encodeURIComponent(rid)}` : '';
});
const brief = computed<string>(() => tcAnomalyBrief(props.item, 80));
const failReason = computed<string>(() => asStr(props.art.errorText) || '未知错误');

// ---------- 原地编辑 ----------
const editing = ref(false);
const saving = ref(false);
const directBusy = ref(false);
const form = ref<TcArtifactForm | null>(null);
const titleEl = ref<HTMLInputElement | null>(null);
const bodyEl = ref<HTMLTextAreaElement | null>(null);
const assigneeAuto = ref(false);

const assigneeOpen = ref(false);
const assigneeLoading = ref(false);
const assigneeItems = shallowRef<AssigneeItem[]>([]);
const assigneeError = ref('');
let assigneeTimer: ReturnType<typeof setTimeout> | null = null;
let assigneeBlurTimer: ReturnType<typeof setTimeout> | null = null;
let assigneeSeq = 0;

let gitlabCfgPromise: Promise<TcGitlabConfig> | null = null;
function loadGitlabConfig(): Promise<TcGitlabConfig> {
  if (!gitlabCfgPromise) {
    gitlabCfgPromise = tcRequest('GET', '/api/ops/gitlab/config')
      .then(res => (res.ok ? tcGitlabConfigFrom(asRec(res.data)) : tcGitlabConfigFrom({})))
      .catch(() => tcGitlabConfigFrom({}));
  }
  return gitlabCfgPromise;
}

function selectedRepo(): string {
  return form.value ? form.value.repo : '';
}

function repoAssignee(): string {
  const f = form.value;
  if (!f) return '';
  if (!f.repo) return f.defaultRepoAssignee;
  const hit = f.options.find(o => o.value === f.repo);
  return hit ? hit.assignee : '';
}

function onRepoChange(): void {
  const f = form.value;
  if (!f) return;
  const dft = repoAssignee();
  const next = tcRepoChangeAssignee(f.assignee, assigneeAuto.value, dft);
  form.value = {
    ...f,
    assignee: next.value,
    assigneeHint: dft
      ? `默认指派人：${dft}（留空时使用）`
      : '这个仓库没有默认指派人（留空则不指派）',
    assigneePlaceholder: dft
      ? `搜索姓名或工号；留空用仓库默认：${dft}`
      : '搜索姓名或工号；留空不指派',
  };
  assigneeAuto.value = next.auto;
  if (assigneeOpen.value) void searchAssignees();
}

function onAssigneeInput(e: Event): void {
  const f = form.value;
  if (!f) return;
  form.value = { ...f, assignee: (e.target as HTMLInputElement).value };
  assigneeAuto.value = false;
  onAssigneeFocusInput();
}

function closeAssigneeMenu(): void {
  assigneeOpen.value = false;
  assigneeItems.value = [];
  assigneeError.value = '';
}

async function searchAssignees(): Promise<void> {
  const f = form.value;
  if (!f) return;
  const repo = tcAssigneeRepo(selectedRepo(), f.defaultRepo);
  assigneeOpen.value = true;
  const seq = ++assigneeSeq;
  if (!repo) {
    assigneeLoading.value = false;
    assigneeItems.value = [];
    assigneeError.value = '';
    return;
  }
  const q = f.assignee.trim();
  const defAsg = repoAssignee();
  assigneeLoading.value = true;
  assigneeError.value = '';
  try {
    const res = await tcRequest(
      'GET',
      `/api/testclaw/gitlab/users?repo=${encodeURIComponent(repo)}&q=${encodeURIComponent(q)}`,
    );
    if (seq !== assigneeSeq) return;
    const data = asRec(res.data);
    if (!res.ok || data.success === false) {
      assigneeItems.value = [];
      assigneeError.value = asStr(data.message) || '搜索失败';
      return;
    }
    const items: AssigneeItem[] = [];
    if (defAsg && !q) items.push({ name: '', sub: defAsg });
    for (const u of asRecArray(data.users)) {
      items.push({
        name: asStr(u.name || u.username),
        sub: asStr(u.username) ? `@${asStr(u.username)}` : '',
      });
    }
    assigneeItems.value = items;
  } catch (e) {
    if (seq !== assigneeSeq) return;
    assigneeItems.value = [];
    assigneeError.value = '搜索失败，可手动输入';
  } finally {
    if (seq === assigneeSeq) assigneeLoading.value = false;
  }
}

function onAssigneeFocus(): void {
  void searchAssignees();
}

function onAssigneeFocusInput(): void {
  if (assigneeTimer) clearTimeout(assigneeTimer);
  assigneeTimer = setTimeout(() => {
    assigneeTimer = null;
    void searchAssignees();
  }, 250);
}

function onAssigneeKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.stopPropagation();
    closeAssigneeMenu();
  }
}

function onAssigneeBlur(): void {
  if (assigneeBlurTimer) clearTimeout(assigneeBlurTimer);
  assigneeBlurTimer = setTimeout(() => {
    assigneeBlurTimer = null;
    closeAssigneeMenu();
  }, 160);
}

function pickAssignee(item: AssigneeItem): void {
  const f = form.value;
  if (f) form.value = { ...f, assignee: item.name };
  closeAssigneeMenu();
}

async function beginEdit(): Promise<void> {
  if (editing.value) return;
  const cfg = await loadGitlabConfig();
  form.value = tcArtifactEditInitial(props.art, cfg);
  assigneeAuto.value = false;
  editing.value = true;
  await nextTick();
  const el = bodyEl.value;
  if (el) {
    el.focus();
    el.style.height = 'auto';
    el.style.height = `${Math.max(140, el.scrollHeight)}px`;
  }
}

function cancelEdit(): void {
  editing.value = false;
  form.value = null;
  closeAssigneeMenu();
  if (assigneeTimer) { clearTimeout(assigneeTimer); assigneeTimer = null; }
  if (assigneeBlurTimer) { clearTimeout(assigneeBlurTimer); assigneeBlurTimer = null; }
}

async function saveEdit(): Promise<void> {
  const f = form.value;
  if (!f || saving.value) return;
  const checked = tcArtifactEditPatch(f);
  if (!checked.ok || !checked.patch) {
    toast(checked.error || '标题和正文不能都为空', 'warning');
    titleEl.value?.focus();
    return;
  }
  const artId = asStr(props.art.id);
  saving.value = true;
  try {
    const res = await tcRequest('PATCH', `/api/testclaw/artifacts/${encodeURIComponent(artId)}`, checked.patch);
    const data = asRec(res.data);
    if (!res.ok || data.success === false) {
      throw new Error(asStr(data.message) || `保存失败（HTTP ${res.status}）`);
    }
    if (data.inflight_submit) {
      toast('已保存。但这条已有下发中的提交任务，AI 仍按旧稿提交；需要重新下发才会用新稿', 'warning');
    } else {
      toast('已保存', 'success');
    }
    cancelEdit();
    emit('refresh');
  } catch (e) {
    toast(`保存失败：${errMsg(e)}`, 'error');
  } finally {
    saving.value = false;
  }
}

function onFormKeydown(e: KeyboardEvent, where: 'title' | 'body'): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    cancelEdit();
    return;
  }
  if (where === 'title' && e.key === 'Enter') {
    e.preventDefault();
    bodyEl.value?.focus();
    return;
  }
  if (where === 'body' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    void saveEdit();
  }
}

async function directSubmit(): Promise<void> {
  if (directBusy.value) return;
  if (!window.confirm('直接把这条 issue 草稿提交到 GitLab？会创建真实 issue，提交后不能撤回。')) return;
  directBusy.value = true;
  const artId = asStr(props.art.id);
  try {
    const res = await tcRequest('POST', `/api/testclaw/artifacts/${encodeURIComponent(artId)}/submit`, {});
    const r = asRec(res.data);
    if (!res.ok || r.success === false) {
      toast(asStr(r.message) || `提交失败（${res.status}）`, 'error');
      emit('refresh');
      return;
    }
    const url = asStr(r.issue_url) || asStr(asRec(r.artifact).issue_url);
    toast(url ? `issue 已提交：${url}` : 'issue 已提交', 'success');
    emit('refresh');
  } catch (e) {
    toast(`提交失败: ${errMsg(e)}`, 'error');
  } finally {
    directBusy.value = false;
  }
}

function onToggle(): void {
  emit('toggle', asStr(props.art.kind));
}

onBeforeUnmount(() => {
  if (assigneeTimer) clearTimeout(assigneeTimer);
  if (assigneeBlurTimer) clearTimeout(assigneeBlurTimer);
});
</script>

<template>
  <div
    :id="`tc-draft-${asStr(art.id)}`"
    class="tc-na-draft"
    :data-kind="asStr(art.kind)"
  >
    <div class="tc-na-draft-h">
      <span v-if="selectable" class="tc-na-draft-pick">
        <input
          class="tc-na-draft-cb"
          type="checkbox"
          :data-kind="asStr(art.kind)"
          :checked="checked"
          @change="onToggle"
        />
        <b>{{ label }}</b>
      </span>
      <b v-else class="tc-na-draft-label">{{ label }}</b>
      <span class="tc-na-draft-op-wrap">
        <span
          v-if="opLabel"
          class="tc-na-draft-op"
          :class="opKind === 'update' ? 'is-update' : 'is-create'"
        >{{ opLabel }}</span>
        <span class="tc-na-draft-id">#{{ asStr(art.id) }}</span>
      </span>
    </div>

    <div v-show="!editing" class="tc-na-draft-body">
      <div v-if="isIssue" class="tc-na-draft-src">
        来源：巡检
        <template v-if="sourceHref">
          <a :href="sourceHref" target="_blank" rel="noopener">#{{ asStr(resultId) }}</a>
        </template>
        <template v-else>本巡检</template>
        · 异常 #{{ asStr(item.id) }} · {{ brief }}
      </div>
      <div class="tc-na-draft-t">{{ content.title }}</div>
      <template v-if="content.paras.length">
        <div v-for="(p, i) in content.paras" :key="`${i}-${p.slice(0, 12)}`" class="tc-na-draft-p">{{ p }}</div>
      </template>
      <div v-else class="tc-na-draft-p">（无正文）</div>
      <div v-if="points.show" class="tc-na-draft-cps" :class="{ 'is-missing': points.missing }">
        <div class="tc-na-draft-cps-t">{{ points.title }}</div>
        <template v-if="points.missing">
          <div class="tc-na-draft-cps-empty">缺修改点，不能提交；请重新起草并写清改了哪几处。</div>
        </template>
        <template v-else>
          <ul class="tc-na-draft-cps-list">
            <li v-for="(p, i) in points.points" :key="`${i}-${p}`">{{ p }}</li>
          </ul>
        </template>
      </div>
    </div>

    <div class="tc-na-draft-editbox" :hidden="!editing">
      <div v-if="form && editing" class="tc-draft-edit">
        <label class="tc-draft-edit-label">标题</label>
        <input
          ref="titleEl"
          class="tc-draft-edit-in tc-draft-edit-title"
          type="text"
          maxlength="200"
          :value="form.title"
          :placeholder="form.isIssue ? 'issue 标题' : '经验标题'"
          @input="form = { ...form, title: ($event.target as HTMLInputElement).value }"
          @keydown="onFormKeydown($event, 'title')"
        />
        <template v-if="form.isIssue">
          <label class="tc-draft-edit-label">标签</label>
          <input
            class="tc-draft-edit-in tc-draft-edit-labels"
            type="text"
            :value="form.labelsText"
            :placeholder="form.labelsPlaceholder"
            @input="form = { ...form, labelsText: ($event.target as HTMLInputElement).value }"
          />
          <label class="tc-draft-edit-label">仓库</label>
          <select
            class="tc-draft-edit-in tc-draft-edit-repo"
            :value="form.repo"
            @change="form = { ...form, repo: ($event.target as HTMLSelectElement).value }; onRepoChange()"
          >
            <option
              v-for="opt in form.options"
              :key="opt.value"
              :value="opt.value"
              :title="opt.title || opt.value"
            >{{ opt.label }}</option>
          </select>
          <label class="tc-draft-edit-label">指派人</label>
          <div class="tc-assignee-wrap">
            <input
              class="tc-draft-edit-in tc-draft-edit-assignee"
              type="text"
              :value="form.assignee"
              :placeholder="form.assigneePlaceholder"
              @input="onAssigneeInput"
              @focus="onAssigneeFocus"
              @keydown="onAssigneeKeydown"
              @blur="onAssigneeBlur"
            />
            <div v-if="assigneeOpen" class="tc-assignee-menu">
              <div v-if="!tcAssigneeRepo(selectedRepo(), form.defaultRepo)" class="tc-assignee-empty">
                没有可用仓库，无法搜索成员；可直接手填姓名工号
              </div>
              <template v-else>
                <div v-if="assigneeLoading" class="tc-assignee-empty">搜索中…</div>
                <div v-else-if="assigneeError" class="tc-assignee-empty">{{ assigneeError }}</div>
                <template v-else>
                  <div
                    v-for="(it, idx) in assigneeItems"
                    :key="`${idx}-${it.name}-${it.sub}`"
                    class="tc-assignee-item"
                    @mousedown.prevent="pickAssignee(it)"
                  >
                    <span class="tc-assignee-name">{{ it.name || '使用仓库默认' }}</span>
                    <span class="tc-assignee-user">{{ it.sub }}</span>
                  </div>
                  <div v-if="!assigneeItems.length" class="tc-assignee-empty">没有匹配的用户</div>
                </template>
              </template>
            </div>
          </div>
          <div class="tc-draft-edit-hint">{{ form.assigneeHint }}</div>
        </template>
        <label class="tc-draft-edit-label">正文</label>
        <textarea
          ref="bodyEl"
          class="tc-draft-edit-in tc-draft-edit-body"
          spellcheck="false"
          :value="form.bodyMd"
          placeholder="支持 Markdown：## 小标题、- 列表、`代码`"
          @input="form = { ...form, bodyMd: ($event.target as HTMLTextAreaElement).value }"
          @keydown="onFormKeydown($event, 'body')"
        ></textarea>
        <div class="tc-draft-edit-bar">
          <span class="tc-draft-edit-note">保存只更新草稿内容，不会自动提交；提不提交仍在下面按钮决定。</span>
          <span class="tc-draft-edit-btns">
            <button type="button" class="tc-edit-btn" @click="cancelEdit">取消</button>
            <button type="button" class="tc-edit-btn tc-edit-btn-primary" :disabled="saving" @click="saveEdit">
              {{ saving ? '保存中…' : '保存' }}
            </button>
          </span>
        </div>
      </div>
    </div>

    <div v-show="!editing" class="tc-na-draft-foot">
      <span v-if="failed" class="tc-na-draft-meta tc-na-draft-fail">失败原因：{{ failReason }}</span>
      <span v-else class="tc-na-draft-meta">{{ metaText }}</span>
      <span class="tc-na-draft-acts">
        <button
          v-if="failed"
          type="button"
          class="tc-draft-act"
          :disabled="directBusy"
          @click="directSubmit"
        >⇪ 重试提交</button>
        <button type="button" class="tc-draft-act" @click="beginEdit">✎ 手动编辑</button>
      </span>
    </div>
  </div>
</template>

<style scoped>
.tc-na-draft {
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-2);
  padding: 10px 12px;
  margin-bottom: 10px;
}

.tc-na-draft-h {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.tc-na-draft-pick {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  cursor: pointer;
}

.tc-na-draft-label {
  font-size: var(--fs-12, 12px);
  color: var(--t);
}

.tc-na-draft-op-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tc-na-draft-op {
  padding: 1px 6px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
}

.tc-na-draft-op.is-create {
  color: var(--g);
  background: color-mix(in srgb, var(--g) 13%, transparent);
}

.tc-na-draft-op.is-update {
  color: var(--y);
  background: color-mix(in srgb, var(--y) 13%, transparent);
}

.tc-na-draft-id {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
}

.tc-na-draft-src {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-bottom: 6px;
}

.tc-na-draft-src a {
  color: var(--c);
  text-decoration: none;
}

.tc-na-draft-src a:hover {
  text-decoration: underline;
}

.tc-na-draft-t {
  font-size: var(--fs-13, 13px);
  font-weight: var(--tc-fw-600, 600);
  color: var(--t);
  margin-bottom: 4px;
  word-break: break-word;
}

.tc-na-draft-p {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
  margin-bottom: 4px;
}

.tc-na-draft-cps {
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px dashed var(--bd);
  border-radius: var(--tc-radius-6, 6px);
}

.tc-na-draft-cps.is-missing {
  border-color: var(--r);
}

.tc-na-draft-cps-t {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-bottom: 4px;
}

.tc-na-draft-cps-list {
  margin: 0;
  padding-left: 18px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
}

.tc-na-draft-cps-empty {
  font-size: var(--fs-12, 12px);
  color: var(--r);
}

.tc-draft-edit-label {
  display: block;
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  margin: 8px 0 4px;
}

.tc-draft-edit-in {
  width: 100%;
  box-sizing: border-box;
  padding: 8px 10px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  background: var(--surface-solid, var(--surface-2));
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  outline: none;
  font-family: inherit;
}

.tc-draft-edit-in:focus {
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.tc-draft-edit-body {
  resize: vertical;
  min-height: 140px;
  line-height: 1.6;
}

.tc-draft-edit-hint {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-top: 4px;
}

.tc-assignee-wrap {
  position: relative;
}

.tc-assignee-menu {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  z-index: 5;
  max-height: 220px;
  overflow: auto;
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-solid, var(--surface-2));
  box-shadow: 0 6px 18px var(--shadow);
}

.tc-assignee-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  font-size: var(--fs-12, 12px);
  cursor: pointer;
}

.tc-assignee-item:hover {
  background: var(--surface-3);
}

.tc-assignee-name {
  color: var(--t);
}

.tc-assignee-user {
  color: var(--t2);
  font-size: var(--fs-11, 11px);
}

.tc-assignee-empty {
  padding: 6px 10px;
  font-size: var(--fs-12, 12px);
  color: var(--t2);
}

.tc-draft-edit-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 10px;
}

.tc-draft-edit-note {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  flex: 1;
  min-width: 160px;
}

.tc-draft-edit-btns {
  display: inline-flex;
  gap: 8px;
}

.tc-edit-btn {
  padding: 4px 12px;
  font-size: var(--fs-12, 12px);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  cursor: pointer;
}

.tc-edit-btn-primary {
  border-color: var(--c);
  background: var(--c);
  color: var(--surface-solid, var(--surface-2));
}

.tc-edit-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.tc-na-draft-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--bd);
}

.tc-na-draft-meta {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  flex: 1;
  min-width: 120px;
}

.tc-na-draft-fail {
  color: var(--r);
}

.tc-na-draft-acts {
  display: inline-flex;
  gap: 8px;
}

.tc-draft-act {
  padding: 2px 8px;
  font-size: var(--fs-11, 11px);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  cursor: pointer;
}

.tc-draft-act:hover {
  border-color: var(--c);
  color: var(--c);
}

.tc-draft-act:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
