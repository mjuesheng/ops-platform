<script setup lang="ts">
/**
 * 批量分类弹窗（迁移自旧 test-suite.js 的 openBatchClassifyModal / submitBatchClassify）。
 *
 * 只更新勾选的失败记录（POST /api/failures/batch-mark），保留旧 DOM 锚点
 * batch-classify-modal / batch-classify-modal-body / batch-classify-modal-footer /
 * batch-classify-result-desc；提交成功后 emit submitted(updated) 由父组件刷新列表。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton, NModal } from 'naive-ui';
import { batchMarkFailures, getFailureCrhOptions } from '../../api/pipeline';
import {
  apiErrorText,
  batchResultToast,
  batchSummaryText,
  buildBatchPayload,
  createBatchClassifyForm,
  errorMessage,
  parseCrhOptions,
  validateBatchForm,
  type BatchClassifyFormData,
  type CrhOptions,
  type FailureRow,
} from './pipelineAnalysisModel';

const props = defineProps<{
  show: boolean;
  rows: FailureRow[];
}>();

const emit = defineEmits<{
  (e: 'update:show', value: boolean): void;
  (e: 'submitted', updated: number): void;
}>();

const form = ref<BatchClassifyFormData>(createBatchClassifyForm());
const options = ref<CrhOptions>({
  testResultOptions: [],
  handleResultOptions: [],
  failReasonOptions: [],
  blockedReasonOptions: [],
});
const loadingOptions = ref(false);
const optionsError = ref('');
const submitting = ref(false);

let cachedOptions: CrhOptions | null = null;
let optionsRequest = 0;
let submitRequest = 0;

onBeforeUnmount(() => {
  optionsRequest += 1;
  submitRequest += 1;
});

const summary = computed(() => batchSummaryText(props.rows));

function notify(message: string, type: 'success' | 'error'): void {
  window.showToast?.(message, type);
}

function close(): void {
  emit('update:show', false);
}

function onShowChange(value: boolean): void {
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
  form.value = createBatchClassifyForm();
  optionsError.value = '';
  await ensureOptions();
}

watch(
  () => props.show,
  (show) => {
    if (show) {
      void open();
    } else {
      // 关闭弹窗时让在途的选项/提交响应失效
      optionsRequest += 1;
      submitRequest += 1;
      submitting.value = false;
    }
  },
);

function onTestResultChange(value: string): void {
  form.value.test_result = value;
  // 切换测试结果时清理互斥/关联字段，避免旧值随载荷写入后端
  form.value.failed_reason = '';
  form.value.failed_reason_detail = {};
  form.value.blocked_reason = '';
  form.value.blocked_reason_detail = '';
  form.value.handle_result = value === 'auto_failed' ? form.value.handle_result : 'unhandle';
}

function onFailedReasonChange(event: Event): void {
  form.value.failed_reason = (event.target as HTMLSelectElement).value;
  form.value.failed_reason_detail = {};
}

function onBlockedReasonChange(event: Event): void {
  form.value.blocked_reason = (event.target as HTMLSelectElement).value;
  form.value.blocked_reason_detail = '';
}

function onHandleResultChange(event: Event): void {
  form.value.handle_result = (event.target as HTMLSelectElement).value;
}

async function submit(): Promise<void> {
  if (submitting.value) return;
  const validation = validateBatchForm(form.value, props.rows);
  if (validation) {
    notify(validation, 'error');
    return;
  }
  const seq = ++submitRequest;
  const total = props.rows.length;
  submitting.value = true;
  try {
    const result = await batchMarkFailures(buildBatchPayload(form.value, props.rows));
    if (seq !== submitRequest) return;
    const failure = apiErrorText(result);
    if (failure) throw new Error(failure);
    const updated = typeof result.updated === 'number' ? result.updated : 0;
    submitting.value = false;
    notify(batchResultToast(updated, total), 'success');
    emit('submitted', updated);
    window.dispatchEvent(new CustomEvent('pipeline-classify-saved'));
    close();
  } catch (error) {
    if (seq !== submitRequest) return;
    submitting.value = false;
    notify(`批量分类失败: ${errorMessage(error)}`, 'error');
  }
}

defineExpose({
  close,
  submit,
});
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="📝 批量分类（按失败原因）"
    class="batch-classify-modal-host"
    @update:show="onShowChange"
  >
    <div id="batch-classify-modal" class="batch-classify-panel">
      <div id="batch-classify-modal-body" class="batch-classify-body">
        <div class="batch-classify-summary">
          已勾选 <strong>{{ summary.count }}</strong> 条失败用例，对应
          <strong>{{ summary.reasonCount }}</strong> 种不同 failure_reason。
        </div>
        <div class="batch-classify-tip">
          💡 提交后只更新勾选的 {{ summary.count }} 条记录，未勾选但 failure_reason 相同的记录不受影响。
        </div>

        <div class="batch-classify-field">
          <span class="batch-classify-label">测试结果</span>
          <div class="batch-classify-options">
            <label
              v-for="opt in options.testResultOptions"
              :key="opt.value"
              class="batch-classify-option"
            >
              <input
                type="radio"
                name="batch-classify-test-result"
                :value="opt.value"
                :checked="form.test_result === opt.value"
                @change="onTestResultChange(opt.value)"
              />
              {{ opt.label }}
            </label>
          </div>
        </div>

        <template v-if="form.test_result === 'auto_failed'">
          <div class="batch-classify-field">
            <span class="batch-classify-label">失败分类</span>
            <select
              id="batch-classify-failed-reason"
              class="batch-classify-select"
              :value="form.failed_reason"
              @change="onFailedReasonChange"
            >
              <option value="">请选择失败分类</option>
              <option v-for="opt in options.failReasonOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </div>
          <div class="batch-classify-field">
            <span class="batch-classify-label">处理结果</span>
            <select
              id="batch-classify-handle-result"
              class="batch-classify-select"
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
          <div class="batch-classify-field">
            <span class="batch-classify-label">阻塞原因</span>
            <select
              id="batch-classify-blocked-reason"
              class="batch-classify-select"
              :value="form.blocked_reason"
              @change="onBlockedReasonChange"
            >
              <option value="">请选择阻塞原因</option>
              <option v-for="opt in options.blockedReasonOptions" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </div>
        </template>

        <div class="batch-classify-field">
          <span class="batch-classify-label">备注</span>
          <textarea
            id="batch-classify-result-desc"
            v-model="form.result_desc"
            class="batch-classify-textarea"
            placeholder="可选备注"
          ></textarea>
        </div>
        <div v-if="optionsError" class="batch-classify-options-error">{{ optionsError }}</div>
        <div v-if="loadingOptions" class="batch-classify-options-loading">选项加载中...</div>
      </div>
      <div id="batch-classify-modal-footer" class="batch-classify-footer">
        <NButton size="small" :disabled="submitting" @click="close">取消</NButton>
        <NButton size="small" type="primary" :loading="submitting" :disabled="submitting" @click="submit">
          {{ submitting ? '提交中…' : '提交' }}
        </NButton>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.batch-classify-panel {
  --bc-fs-11: 11px;
  --bc-fs-12: 12px;
  --bc-fs-13: 13px;
  --bc-radius-4: 4px;
  --bc-fw-600: 600;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.batch-classify-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.batch-classify-summary {
  font-size: var(--bc-fs-13);
  color: var(--t);
}

.batch-classify-tip {
  padding: 8px 10px;
  border-radius: var(--bc-radius-4);
  background: var(--surface-2);
  color: var(--t2);
  font-size: var(--bc-fs-12);
}

.batch-classify-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.batch-classify-label {
  font-size: var(--bc-fs-13);
  font-weight: var(--bc-fw-600);
  color: var(--t);
}

.batch-classify-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.batch-classify-option {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--bc-fs-13);
  color: var(--t);
  cursor: pointer;
}

.batch-classify-select,
.batch-classify-textarea {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--bc-radius-4);
  background: var(--bg);
  color: var(--t);
  font-size: var(--bc-fs-12);
  font-family: inherit;
}

.batch-classify-textarea {
  min-height: 80px;
  resize: vertical;
}

.batch-classify-options-error {
  color: var(--r);
  font-size: var(--bc-fs-11);
}

.batch-classify-options-loading {
  color: var(--t2);
  font-size: var(--bc-fs-11);
}

.batch-classify-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
