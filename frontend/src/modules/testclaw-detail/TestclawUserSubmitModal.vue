<!--
  「按我说的提交」弹窗（旧 tcOpenUserSubmit / tcUserSubmitToggle / tcUserSubmitRepoChange /
  tcUserSubmitConfirm 2785–2958 行）。
  职责：直接给 issue / 经验内容跳过重新诊断与草稿生成；两类可同时勾选。
  数据来源：GET /api/ops/gitlab/config（仓库列表与默认指派人）；
           POST /api/testclaw/reviews/:id/decide（载荷由 testclawReviewModel.tcUserSubmitDecide 生成）。
  口径：校验顺序与文案、仓库默认指派人带入、说明文本拼装均与旧实现一致；
        成功后 emit submitted 并关闭，失败恢复按钮并 toast。
-->
<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import type { CSSProperties } from 'vue';
import { tcRequest } from '../../api/testclaw';
import { asRec } from './tcTypes';
import {
  TC_EXP_WEEK_OPTIONS,
  tcGitlabConfigFrom,
  tcRepoChangeAssignee,
  tcUserSubmitDefault,
  tcValidateUserSubmit,
  tcUserSubmitDecide,
} from './testclawReviewModel';
import type { TcRepoOption, TcUserSubmitState } from './testclawReviewModel';

const props = defineProps<{
  show: boolean;
  resultId: string | number;
  reviewId: string | number;
  stage: string;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'submitted'): void;
}>();

const repoList = shallowRef<TcRepoOption[]>([]);
const state = ref<TcUserSubmitState>(tcUserSubmitDefault());
const assigneeAuto = ref(true);
const submitting = ref(false);

const reposLoaded = computed<boolean>(() => repoList.value.length > 0);
const repoOptions = computed(() => repoList.value);
const showTempFields = computed<boolean>(() => state.value.expOn && state.value.expTemp);

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function resetState(repos: TcRepoOption[]): void {
  state.value = tcUserSubmitDefault(repos);
  assigneeAuto.value = true;
}

async function loadRepos(): Promise<TcRepoOption[]> {
  try {
    const res = await tcRequest('GET', '/api/ops/gitlab/config');
    if (!res.ok) return [];
    return tcGitlabConfigFrom(asRec(res.data)).repos;
  } catch {
    // 拉不到仓库配置时仍可提交经验；issue 仓库列表留空由用户看到提示
    return [];
  }
}

watch(
  () => props.show,
  async (show) => {
    if (!show) return;
    submitting.value = false;
    resetState(repoList.value);
    const repos = await loadRepos();
    repoList.value = repos;
    resetState(repos);
  },
  { immediate: true },
);

function onRepoChange(): void {
  const hit = repoList.value.find(r => r.project === state.value.issueRepo);
  const dft = hit ? hit.defaultAssignee : '';
  const next = tcRepoChangeAssignee(state.value.issueAssignee, assigneeAuto.value, dft);
  state.value = { ...state.value, issueAssignee: next.value };
  assigneeAuto.value = next.auto;
}

function onAssigneeInput(e: Event): void {
  const value = (e.target as HTMLInputElement).value;
  state.value = { ...state.value, issueAssignee: value };
  assigneeAuto.value = false;
}

function onExpDesc(e: Event): void {
  state.value = { ...state.value, expDesc: (e.target as HTMLTextAreaElement).value };
}

function onIssueDesc(e: Event): void {
  state.value = { ...state.value, issueDesc: (e.target as HTMLTextAreaElement).value };
}

function onWeeks(e: Event): void {
  state.value = { ...state.value, weeks: (e.target as HTMLSelectElement).value };
}

function onExpEnv(e: Event): void {
  state.value = { ...state.value, expEnv: (e.target as HTMLSelectElement).value !== 'no' };
}

function pillStyle(color: string): CSSProperties {
  return { background: `color-mix(in srgb, ${color} 14%, transparent)`, color };
}

async function onConfirm(): Promise<void> {
  if (submitting.value) return;
  const v = tcValidateUserSubmit(state.value);
  if (!v.ok) {
    toast(v.error || '请检查提交内容', 'error');
    return;
  }
  const built = tcUserSubmitDecide(state.value, props.stage);
  submitting.value = true;
  try {
    const res = await tcRequest(
      'POST',
      `/api/testclaw/reviews/${encodeURIComponent(String(props.reviewId))}/decide`,
      built.payload,
    );
    const data = asRec(res.data);
    if (!res.ok || data.success === false) {
      toast(typeof data.message === 'string' && data.message ? data.message : `提交失败（${res.status}）`, 'error');
      return;
    }
    toast('已记录，等整批下发给执行机', 'success');
    emit('submitted');
    emit('close');
  } catch (e) {
    toast(`提交失败: ${errMsg(e)}`, 'error');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      id="tc-user-submit-modal"
      class="tc-modal-overlay"
      role="dialog"
      aria-modal="true"
      @click.self="emit('close')"
    >
      <div class="tc-modal tc-us-modal">
        <div class="tc-modal-header">
          <h2 class="tc-modal-title">✍️ 按我说的提交</h2>
          <button type="button" class="tc-modal-close" aria-label="关闭" @click="emit('close')">×</button>
        </div>
        <div class="tc-modal-body">
          <div class="tc-us-intro">直接按你写的内容创建并提交，不再重新诊断、不生成草稿。两类可以同时选。</div>
          <div class="tc-us-cards">
            <div class="tc-us-card">
              <label class="tc-us-card-h">
                <input
                  type="checkbox"
                  :checked="state.expOn"
                  @change="state = { ...state, expOn: !state.expOn }"
                />
                <b>提交经验</b>
                <span class="tc-us-badge" :style="pillStyle('var(--g)')">经验库</span>
              </label>
              <div v-if="state.expOn" class="tc-us-fields">
                <div class="tc-us-row">
                  <span class="tc-us-label">是否临时经验</span>
                  <select
                    class="tc-us-select"
                    :value="state.expTemp ? 'yes' : 'no'"
                    @change="state = { ...state, expTemp: ($event.target as HTMLSelectElement).value === 'yes' }"
                  >
                    <option value="no">否</option>
                    <option value="yes">是</option>
                  </select>
                </div>
                <div v-if="showTempFields" class="tc-us-fields tc-us-temp">
                  <div class="tc-us-row">
                    <span class="tc-us-label">有效时长</span>
                    <select class="tc-us-select" :value="state.weeks" @change="onWeeks">
                      <option v-for="w in TC_EXP_WEEK_OPTIONS" :key="w" :value="String(w)">{{ w }} 周</option>
                    </select>
                  </div>
                  <div class="tc-us-row">
                    <span class="tc-us-label">仅适用当前相关环境</span>
                    <select class="tc-us-select" :value="state.expEnv ? 'yes' : 'no'" @change="onExpEnv">
                      <option value="yes">是</option>
                      <option value="no">否</option>
                    </select>
                  </div>
                </div>
                <textarea
                  class="tc-us-textarea"
                  rows="5"
                  placeholder="经验说明：现象、原因、处理办法、适用条件…"
                  :value="state.expDesc"
                  @input="onExpDesc"
                ></textarea>
              </div>
            </div>
            <div class="tc-us-card">
              <label class="tc-us-card-h">
                <input
                  type="checkbox"
                  :checked="state.issueOn"
                  @change="state = { ...state, issueOn: !state.issueOn }"
                />
                <b>提交 issue</b>
                <span class="tc-us-badge" :style="pillStyle('var(--y)')">GitLab</span>
              </label>
              <div v-if="state.issueOn" class="tc-us-fields">
                <div class="tc-us-row">
                  <span class="tc-us-label">仓库</span>
                  <select class="tc-us-select" :value="state.issueRepo" @change="state = { ...state, issueRepo: ($event.target as HTMLSelectElement).value }; onRepoChange()">
                    <template v-if="reposLoaded">
                      <option v-for="r in repoOptions" :key="r.project" :value="r.project">
                        {{ r.name || r.project }}
                      </option>
                    </template>
                    <option v-else value="">（未配置仓库，请先在系统配置里维护 GitLab issue 仓库）</option>
                  </select>
                </div>
                <div class="tc-us-row">
                  <span class="tc-us-label">指派人</span>
                  <input
                    class="tc-us-input"
                    type="text"
                    placeholder="留空则用仓库默认指派人"
                    :value="state.issueAssignee"
                    @input="onAssigneeInput"
                  />
                </div>
                <textarea
                  class="tc-us-textarea"
                  rows="5"
                  placeholder="issue 说明：现象、复现步骤、影响、期望行为…"
                  :value="state.issueDesc"
                  @input="onIssueDesc"
                ></textarea>
              </div>
            </div>
          </div>
        </div>
        <div class="tc-modal-footer">
          <button type="button" class="tc-btn-ghost" @click="emit('close')">取消</button>
          <button type="button" class="tc-btn-primary" :disabled="submitting" @click="onConfirm">
            {{ submitting ? '提交中…' : '确认提交' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tc-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 2100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
}

.tc-modal {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: 88vh;
  overflow: hidden;
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-solid, var(--surface-2));
  box-shadow: 0 12px 32px var(--shadow);
}

.tc-us-modal {
  max-width: 780px;
}

.tc-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--bd);
}

.tc-modal-title {
  margin: 0;
  font-size: var(--fs-15, 15px);
  font-weight: var(--tc-fw-600, 600);
  color: var(--t);
}

.tc-modal-close {
  border: none;
  background: transparent;
  color: var(--t2);
  font-size: var(--fs-18, 18px);
  line-height: 1;
  cursor: pointer;
}

.tc-modal-body {
  padding: 14px 18px;
  overflow: auto;
}

.tc-us-intro {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.7;
  margin-bottom: 12px;
}

.tc-us-cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 720px) {
  .tc-us-cards {
    grid-template-columns: minmax(0, 1fr);
  }
}

.tc-us-card {
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-8, 8px);
  padding: 12px;
  background: var(--surface-2);
}

.tc-us-card-h {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-13, 13px);
  color: var(--t);
  cursor: pointer;
}

.tc-us-badge {
  margin-left: auto;
  padding: 1px 6px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
}

.tc-us-fields {
  margin-top: 10px;
}

.tc-us-temp {
  margin-top: 8px;
  padding: 8px 10px;
  border: 1px dashed var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-3);
}

.tc-us-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.tc-us-label {
  flex: none;
  width: 4.5em;
  font-size: var(--fs-12, 12px);
  color: var(--t2);
}

.tc-us-select,
.tc-us-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  background: var(--surface-solid, var(--surface-2));
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  outline: none;
  font-family: inherit;
}

.tc-us-select:focus,
.tc-us-input:focus {
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.tc-us-textarea {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  padding: 8px 10px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  background: var(--surface-solid, var(--surface-2));
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  outline: none;
  font-family: inherit;
}

.tc-us-textarea:focus {
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.tc-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--bd);
}

.tc-btn-ghost,
.tc-btn-primary {
  padding: 6px 14px;
  font-size: var(--fs-13, 13px);
  border-radius: var(--tc-radius-6, 6px);
  cursor: pointer;
}

.tc-btn-ghost {
  border: 1px solid var(--bd);
  background: var(--surface-2);
  color: var(--t);
}

.tc-btn-primary {
  border: 1px solid var(--c);
  background: var(--c);
  color: var(--surface-solid, var(--surface-2));
}

.tc-btn-primary:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
