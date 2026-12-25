<script setup lang="ts">
/**
 * 用例分类弹窗（迁移自旧 test-suite.js 的 openClassifyModal / renderClassifyForm /
 * renderFailedReasonDetail / renderBlockedReasonDetail / saveClassify）。
 *
 * 由 PipelineAnalysis 通过 props 传入当前失败行与旧字段，提交 PUT /api/failures/:id；
 * 保留旧静态 DOM 的 id / radio name（classify-modal、classify-id、classify-result-desc 等）。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton, NModal } from 'naive-ui';
import { getFailureCrhOptions, updateFailure } from '../../api/pipeline';
import {
  addBugId,
  apiErrorText,
  buildClassifyForm,
  buildClassifyPayload,
  detailText,
  detailValueList,
  errorMessage,
  failedReasonDetailTemplate,
  groupDetailKey,
  optionDetailKey,
  parseCrhOptions,
  removeBugId,
  setDetailText,
  toggleDetailValue,
  validateClassifyForm,
  type ClassifyFormData,
  type CrhGroup,
  type CrhOption,
  type CrhOptions,
  type FailureRow,
} from './pipelineAnalysisModel';

const props = defineProps<{
  show: boolean;
  failureId: string;
  row: FailureRow | null;
  failureType: string;
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'saved'): void;
}>();

const form = ref<ClassifyFormData>(buildClassifyForm('', null, ''));
const options = ref<CrhOptions>({
  testResultOptions: [],
  handleResultOptions: [],
  failReasonOptions: [],
  blockedReasonOptions: [],
});
const loadingOptions = ref(false);
const optionsError = ref('');
const saving = ref(false);
const bugInput = ref('');
const blockedBugInput = ref('');

let cachedOptions: CrhOptions | null = null;
let optionsRequest = 0;
let saveRequest = 0;
let openSession = 0;

onBeforeUnmount(() => {
  optionsRequest += 1;
  saveRequest += 1;
});

function notify(message: string, type: 'success' | 'error'): void {
  window.showToast?.(message, type);
}

function close(): void {
  openSession += 1;
  saveRequest += 1;
  saving.value = false;
  emit('update:show', false);
}

function onShowChange(value: boolean): void {
  if (!value) {
    openSession += 1;
    saveRequest += 1;
    saving.value = false;
  }
  emit('update:show', value);
}

async function ensureOptions(): Promise<void> {
  if (cachedOptions) {
    options.value = cachedOptions;
    return;
  }
  const seq = ++optionsRequest;
  loadingOptions.value = true;
  optionsError.value = '';
  try {
    const raw = await getFailureCrhOptions();
    if (seq !== optionsRequest) return;
    const failure = apiErrorText(raw);
    if (failure) throw new Error(failure);
    const parsed = parseCrhOptions(raw);
    options.value = parsed;
    cachedOptions = parsed;
    loadingOptions.value = false;
  } catch (error) {
    if (seq !== optionsRequest) return;
    loadingOptions.value = false;
    optionsError.value = `选项加载失败: ${errorMessage(error)}`;
  }
}

async function open(): Promise<void> {
  openSession += 1;
  saveRequest += 1;
  saving.value = false;
  form.value = buildClassifyForm(props.failureId, props.row, props.failureType);
  bugInput.value = '';
  blockedBugInput.value = '';
  optionsError.value = '';
  await ensureOptions();
}

watch(
  () => props.show,
  (show) => {
    if (show) void open();
  },
);

const failedReasonOption = computed<CrhOption | null>(() => {
  const value = form.value.failed_reason;
  if (!value) return null;
  return options.value.failReasonOptions.find((item) => item.value === value) ?? null;
});

const blockedReasonOption = computed<CrhOption | null>(() => {
  const value = form.value.blocked_reason;
  if (!value) return null;
  return options.value.blockedReasonOptions.find((item) => item.value === value) ?? null;
});

const bugIds = computed<string[]>(() => detailValueList(form.value.failed_reason_detail, 'product_bug'));
const blockedBugIds = computed<string[]>(() =>
  detailValueList(form.value.blocked_reason_detail, 'product_bug'),
);

function blockedDetail(): Record<string, unknown> {
  const value = form.value.blocked_reason_detail;
  return value && typeof value === 'object' ? value : {};
}

function failedGroupKey(group: CrhGroup, option: CrhOption): string {
  return groupDetailKey(group, optionDetailKey(option));
}

function failedChecked(key: string, value: string): boolean {
  return detailValueList(form.value.failed_reason_detail, key).includes(value);
}

function blockedChecked(key: string, value: string): boolean {
  return detailValueList(form.value.blocked_reason_detail, key).includes(value);
}

function onTestResultChange(value: string): void {
  form.value.test_result = value;
}

function onFailedReasonChange(event: Event): void {
  form.value.failed_reason = (event.target as HTMLSelectElement).value;
  form.value.failed_reason_detail = failedReasonDetailTemplate();
}

function onBlockedReasonChange(event: Event): void {
  form.value.blocked_reason = (event.target as HTMLSelectElement).value;
  form.value.blocked_reason_detail = '';
}

function onHandleResultChange(event: Event): void {
  form.value.handle_result = (event.target as HTMLSelectElement).value;
}

function onFailedToggle(key: string, value: string, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  form.value.failed_reason_detail = toggleDetailValue(
    form.value.failed_reason_detail,
    key,
    value,
    checked,
  );
}

function onFailedText(key: string, event: Event): void {
  form.value.failed_reason_detail = setDetailText(
    form.value.failed_reason_detail,
    key,
    (event.target as HTMLInputElement).value,
  );
}

function onBlockedToggle(key: string, value: string, event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  form.value.blocked_reason_detail = toggleDetailValue(blockedDetail(), key, value, checked);
}

function onBlockedText(key: string, event: Event): void {
  form.value.blocked_reason_detail = setDetailText(
    blockedDetail(),
    key,
    (event.target as HTMLInputElement).value,
  );
}

function addBug(): void {
  form.value.failed_reason_detail = addBugId(form.value.failed_reason_detail, bugInput.value);
  bugInput.value = '';
}

function removeBug(bugId: string): void {
  form.value.failed_reason_detail = removeBugId(form.value.failed_reason_detail, bugId);
}

function addBlockedBug(): void {
  form.value.blocked_reason_detail = addBugId(blockedDetail(), blockedBugInput.value);
  blockedBugInput.value = '';
}

function removeBlockedBug(bugId: string): void {
  form.value.blocked_reason_detail = removeBugId(blockedDetail(), bugId);
}

async function save(): Promise<void> {
  if (saving.value) return;
  const current = form.value;
  const validation = validateClassifyForm(current);
  if (validation) {
    notify(validation, 'error');
    return;
  }
  const session = openSession;
  const seq = ++saveRequest;
  saving.value = true;
  try {
    const result = await updateFailure(current.id, buildClassifyPayload(current));
    if (seq !== saveRequest) return;
    const failure = apiErrorText(result);
    if (failure) throw new Error(failure);
    notify('分类已更新', 'success');
    emit('saved');
    window.dispatchEvent(new CustomEvent('pipeline-classify-saved'));
    if (session !== openSession) return;
    saving.value = false;
    close();
  } catch (error) {
    if (seq !== saveRequest) return;
    saving.value = false;
    notify(`保存失败: ${errorMessage(error)}`, 'error');
  }
}

defineExpose({
  close,
  save,
});
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="用例标记分类"
    class="classify-modal-host"
    @update:show="onShowChange"
  >
    <div id="classify-modal" class="classify-modal-panel">
      <div id="classify-modal-body" class="classify-modal-body">
        <input id="classify-id" type="hidden" :value="form.id" />
        <div class="classify-field">
          <span class="classify-label">测试结果</span>
          <div class="classify-options">
            <label
              v-for="opt in options.testResultOptions"
              :key="opt.value"
              class="classify-option"
            >
              <input
                type="radio"
                name="classify-test-result"
                :value="opt.value"
                :checked="form.test_result === opt.value"
                @change="onTestResultChange(opt.value)"
              />
              {{ opt.label }}
            </label>
          </div>
        </div>

        <template v-if="form.test_result === 'auto_failed'">
          <div class="classify-field">
            <span class="classify-label">失败原因</span>
            <select
              id="classify-failed-reason"
              class="classify-select"
              :value="form.failed_reason"
              @change="onFailedReasonChange"
            >
              <option value="">请选择失败原因</option>
              <option v-for="opt in options.failReasonOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
            <div id="classify-failed-detail" class="classify-detail">
              <template v-if="failedReasonOption">
                <template v-if="failedReasonOption.subType === 'tagInput'">
                  <span class="classify-sub-label">BugID</span>
                  <div id="classify-bug-ids" class="classify-chips">
                    <span v-for="bugId in bugIds" :key="bugId" class="classify-chip">
                      {{ bugId }}
                      <button
                        type="button"
                        class="classify-chip-remove"
                        aria-label="移除BugID"
                        @click="removeBug(bugId)"
                      >✕</button>
                    </span>
                  </div>
                  <input
                    id="classify-bug-input"
                    v-model="bugInput"
                    type="text"
                    class="classify-text-input"
                    placeholder="输入BugID回车添加"
                    @keydown.enter.prevent="addBug"
                  />
                </template>
                <template v-else-if="failedReasonOption.subType === 'checkbox' && failedReasonOption.subGroups">
                  <div
                    v-for="group in failedReasonOption.subGroups"
                    :key="group.label"
                    class="classify-subgroup"
                  >
                    <div class="classify-sub-label">{{ group.label }}</div>
                    <div class="classify-options">
                      <label
                        v-for="opt in group.options"
                        :key="opt.value"
                        class="classify-option"
                      >
                        <input
                          type="checkbox"
                          :value="opt.value"
                          :checked="failedChecked(failedGroupKey(group, failedReasonOption), opt.value)"
                          @change="onFailedToggle(failedGroupKey(group, failedReasonOption), opt.value, $event)"
                        />
                        {{ opt.label }}
                      </label>
                    </div>
                  </div>
                </template>
                <template v-else-if="failedReasonOption.subType === 'checkbox' && failedReasonOption.subOptions">
                  <div class="classify-options">
                    <label
                      v-for="opt in failedReasonOption.subOptions"
                      :key="opt.value"
                      class="classify-option"
                    >
                      <input
                        type="checkbox"
                        :value="opt.value"
                        :checked="failedChecked(optionDetailKey(failedReasonOption), opt.value)"
                        @change="onFailedToggle(optionDetailKey(failedReasonOption), opt.value, $event)"
                      />
                      {{ opt.label }}
                    </label>
                  </div>
                </template>
                <template v-else-if="failedReasonOption.subType === 'groupedCheckbox' && failedReasonOption.subGroups">
                  <div
                    v-for="group in failedReasonOption.subGroups"
                    :key="group.label"
                    class="classify-subgroup"
                  >
                    <div class="classify-sub-label">{{ group.label }}</div>
                    <div class="classify-options">
                      <label
                        v-for="opt in group.options"
                        :key="opt.value"
                        class="classify-option"
                      >
                        <input
                          type="checkbox"
                          :value="opt.value"
                          :checked="failedChecked(failedGroupKey(group, failedReasonOption), opt.value)"
                          @change="onFailedToggle(failedGroupKey(group, failedReasonOption), opt.value, $event)"
                        />
                        {{ opt.label }}
                      </label>
                    </div>
                  </div>
                </template>
                <template v-else-if="failedReasonOption.subType === 'textInput'">
                  <input
                    type="text"
                    class="classify-text-input"
                    :value="detailText(form.failed_reason_detail, optionDetailKey(failedReasonOption))"
                    @input="onFailedText(optionDetailKey(failedReasonOption), $event)"
                  />
                </template>
              </template>
            </div>
          </div>
          <div class="classify-field">
            <span class="classify-label">处理结果</span>
            <select
              id="classify-handle-result"
              class="classify-select"
              :value="form.handle_result"
              @change="onHandleResultChange"
            >
              <option value="unhandle">未处理</option>
              <option v-for="opt in options.handleResultOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </div>
        </template>

        <template v-if="form.test_result === 'block'">
          <div class="classify-field">
            <span class="classify-label">阻塞原因</span>
            <select
              id="classify-blocked-reason"
              class="classify-select"
              :value="form.blocked_reason"
              @change="onBlockedReasonChange"
            >
              <option value="">请选择阻塞原因</option>
              <option v-for="opt in options.blockedReasonOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
            <div id="classify-blocked-detail" class="classify-detail">
              <template v-if="blockedReasonOption">
                <template v-if="blockedReasonOption.subType === 'tagInput'">
                  <span class="classify-sub-label">BugID</span>
                  <div id="classify-blocked-bug-ids" class="classify-chips">
                    <span v-for="bugId in blockedBugIds" :key="bugId" class="classify-chip">
                      {{ bugId }}
                      <button
                        type="button"
                        class="classify-chip-remove"
                        aria-label="移除BugID"
                        @click="removeBlockedBug(bugId)"
                      >✕</button>
                    </span>
                  </div>
                  <input
                    id="classify-blocked-bug-input"
                    v-model="blockedBugInput"
                    type="text"
                    class="classify-text-input"
                    placeholder="输入BugID回车添加"
                    @keydown.enter.prevent="addBlockedBug"
                  />
                </template>
                <template v-else-if="blockedReasonOption.subType === 'checkbox' && blockedReasonOption.subGroups">
                  <div
                    v-for="group in blockedReasonOption.subGroups"
                    :key="group.label"
                    class="classify-subgroup"
                  >
                    <div class="classify-sub-label">{{ group.label }}</div>
                    <div class="classify-options">
                      <label
                        v-for="opt in group.options"
                        :key="opt.value"
                        class="classify-option"
                      >
                        <input
                          type="checkbox"
                          :value="opt.value"
                          :checked="blockedChecked(failedGroupKey(group, blockedReasonOption), opt.value)"
                          @change="onBlockedToggle(failedGroupKey(group, blockedReasonOption), opt.value, $event)"
                        />
                        {{ opt.label }}
                      </label>
                    </div>
                  </div>
                </template>
                <template v-else-if="blockedReasonOption.subType === 'checkbox' && blockedReasonOption.subOptions">
                  <div class="classify-options">
                    <label
                      v-for="opt in blockedReasonOption.subOptions"
                      :key="opt.value"
                      class="classify-option"
                    >
                      <input
                        type="checkbox"
                        :value="opt.value"
                        :checked="blockedChecked(optionDetailKey(blockedReasonOption), opt.value)"
                        @change="onBlockedToggle(optionDetailKey(blockedReasonOption), opt.value, $event)"
                      />
                      {{ opt.label }}
                    </label>
                  </div>
                </template>
                <template v-else-if="blockedReasonOption.subType === 'textInput'">
                  <input
                    type="text"
                    class="classify-text-input"
                    :value="detailText(form.blocked_reason_detail, optionDetailKey(blockedReasonOption))"
                    @input="onBlockedText(optionDetailKey(blockedReasonOption), $event)"
                  />
                </template>
              </template>
            </div>
          </div>
        </template>

        <div class="classify-field">
          <span class="classify-label">备注</span>
          <textarea
            id="classify-result-desc"
            v-model="form.result_desc"
            class="classify-textarea"
            rows="2"
            placeholder="可选备注"
          ></textarea>
        </div>
        <div v-if="optionsError" class="classify-options-error">{{ optionsError }}</div>
        <div v-if="loadingOptions" class="classify-options-loading">选项加载中...</div>
      </div>
      <div class="classify-modal-footer">
        <NButton size="small" :disabled="saving" @click="close">取消</NButton>
        <NButton size="small" type="primary" :loading="saving" :disabled="saving" @click="save">保存</NButton>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.classify-modal-panel {
  --cm-fs-11: 11px;
  --cm-fs-12: 12px;
  --cm-fs-13: 13px;
  --cm-radius-4: 4px;
  --cm-radius-10: 10px;
  --cm-fw-600: 600;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.classify-modal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.classify-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.classify-label {
  font-size: var(--cm-fs-13);
  font-weight: var(--cm-fw-600);
  color: var(--t);
}

.classify-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.classify-option {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--cm-fs-13);
  color: var(--t);
  cursor: pointer;
}

.classify-select,
.classify-text-input,
.classify-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--cm-radius-4);
  background: var(--bg);
  color: var(--t);
  font-size: var(--cm-fs-12);
  font-family: inherit;
}

.classify-textarea {
  resize: vertical;
}

.classify-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-left: 12px;
}

.classify-subgroup {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.classify-sub-label {
  font-size: var(--cm-fs-11);
  color: var(--t2);
  font-weight: var(--cm-fw-600);
}

.classify-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.classify-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--cm-radius-10);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--cm-fs-12);
}

.classify-chip-remove {
  border: none;
  background: transparent;
  color: var(--r);
  cursor: pointer;
  font: inherit;
  padding: 0;
}

.classify-options-error {
  color: var(--r);
  font-size: var(--cm-fs-12);
}

.classify-options-loading {
  color: var(--t2);
  font-size: var(--cm-fs-12);
}

.classify-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
