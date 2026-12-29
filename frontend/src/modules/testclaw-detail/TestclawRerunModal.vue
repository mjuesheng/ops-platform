<script setup lang="ts">
/**
 * TestclawRerunModal.vue — 「重新执行运维」弹窗（迁移自旧 Web_UI/pages/testclaw-detail.js 6127–6215）
 *
 * 职责：选择重跑模式（new 新建 / overwrite 覆盖原记录），提交 POST /api/testclaw/results/:id/rerun
 *       （载荷 { mode }）；成功/失败 toast 与 1.5s 刷新定时器由父页面负责（离开页面可取消）。
 * 来源：旧 tcRerunInspection / tcCloseRerunModal / tcSubmitRerun；纯逻辑取 testclawPageModel.ts。
 * 口径：缺省 new；缺记录 id 仅提示「缺少记录ID」且不发请求（避免打到 /results/null）；
 *       执行中按钮禁用；弹窗保留旧 id `tc-rerun-modal`、radio 名 `tc-rerun-mode`、提交按钮 id `tc-rerun-submit`。
 */
import { computed, ref, watch } from 'vue';
import { NButton } from 'naive-ui';
import { tcRequest, tcResultPath } from '../../api/testclaw';
import { asStr } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  tcRerunLabels,
  tcRerunMissingIdText,
  tcRerunMode,
  tcRerunParse,
  tcRerunPayload,
  type TcRerunMode,
} from './testclawPageModel';

const props = defineProps<{
  show: boolean;
  resultId: string | number;
  detail: TcRec | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'success', mode: TcRerunMode): void;
}>();

const mode = ref<TcRerunMode>('new');
const busy = ref(false);
const errorText = ref('');

function toast(text: string, type: string): void {
  window.showToast?.(text, type);
}

const labels = computed(() => tcRerunLabels(props.detail));

watch(
  () => props.show,
  (show) => {
    if (show) {
      mode.value = 'new';
      busy.value = false;
      errorText.value = '';
    }
  },
);

function close(): void {
  if (busy.value) return;
  emit('close');
}

/** 提交重跑：仅显式 overwrite 为覆盖，缺省/非法一律 new */
async function submit(): Promise<void> {
  if (busy.value) return;
  const id = asStr(props.resultId);
  if (!id) {
    errorText.value = tcRerunMissingIdText();
    toast(tcRerunMissingIdText(), 'error');
    return;
  }
  const picked = tcRerunMode(mode.value);
  busy.value = true;
  errorText.value = '';
  try {
    const resp = await tcRequest('POST', tcResultPath(id, '/rerun'), tcRerunPayload(picked));
    const out = tcRerunParse(resp.ok, resp.data);
    if (!out.success) {
      errorText.value = out.error;
      toast(out.error, 'error');
      return;
    }
    emit('close');
    emit('success', picked);
  } catch (error) {
    const text = `重新执行失败: ${error instanceof Error ? error.message : String(error)}`;
    errorText.value = text;
    toast(text, 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      id="tc-rerun-modal"
      class="tc-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="重新执行运维"
      @click.self="close"
    >
      <div class="tc-modal tc-rerun-box">
        <div class="tc-modal-header">
          <h2><span class="icon">↻</span> 重新执行运维</h2>
          <button type="button" class="tc-modal-close" title="关闭" aria-label="关闭" :disabled="busy" @click="close">×</button>
        </div>
        <div class="tc-modal-body">
          <div class="tc-rerun-info">
            环境：<b>{{ labels.envLabel }}</b><br />
            类型：<b>{{ labels.typeLabel }}</b>
          </div>
          <div class="tc-rerun-hint">
            提示词会按该环境<b>当前配置</b>重新生成（不是复用上次的原文），
            凭据由后端从环境配置读取。
          </div>
          <label class="tc-rerun-option">
            <input v-model="mode" type="radio" name="tc-rerun-mode" value="new" :disabled="busy" />
            <span class="tc-rerun-option-text">
              <b>新建一条记录</b><span class="tc-rerun-muted">（推荐）</span><br />
              <span class="tc-rerun-sub">保留下本条记录用于对比，新记录会标注来源</span>
            </span>
          </label>
          <label class="tc-rerun-option">
            <input v-model="mode" type="radio" name="tc-rerun-mode" value="overwrite" :disabled="busy" />
            <span class="tc-rerun-option-text">
              <b>覆盖原记录</b><br />
              <span class="tc-rerun-danger">会清空现有结果并退回待执行，原报告将不可恢复</span>
            </span>
          </label>
          <div v-if="errorText" class="tc-rerun-error" role="alert">{{ errorText }}</div>
        </div>
        <div class="tc-modal-footer">
          <NButton size="small" :disabled="busy" @click="close">取消</NButton>
          <NButton
            id="tc-rerun-submit"
            size="small"
            type="primary"
            :loading="busy"
            :disabled="busy"
            @click="submit"
          >
            {{ busy ? '下发中…' : '开始执行' }}
          </NButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tc-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
}

.tc-modal {
  display: flex;
  flex-direction: column;
  max-height: 88vh;
  overflow: hidden;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 8px);
  background: var(--surface-solid, var(--surface-2));
  box-shadow: 0 12px 32px var(--shadow);
}

.tc-rerun-box {
  width: 560px;
  max-width: 100%;
}

.tc-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--bd);
}

.tc-modal-header h2 {
  margin: 0;
  color: var(--t);
  font-size: var(--fs-15, 15px);
  font-weight: var(--fw-600, 600);
}

.tc-modal-close {
  border: 0;
  background: var(--surface-2);
  color: var(--t2);
  font-size: var(--fs-16, 16px);
  line-height: 1;
  cursor: pointer;
}

.tc-modal-body {
  padding: 18px 20px;
  overflow: auto;
}

.tc-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  padding: 12px 20px;
  border-top: 1px solid var(--bd);
}

.tc-rerun-info {
  margin-bottom: 16px;
  color: var(--t);
  font-size: var(--fs-13, 13px);
  line-height: 1.9;
}

.tc-rerun-hint {
  margin-bottom: 14px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}

.tc-rerun-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 8px;
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  cursor: pointer;
}

.tc-rerun-option input {
  margin-top: 3px;
}

.tc-rerun-option-text {
  font-size: var(--fs-13, 13px);
  line-height: 1.6;
}

.tc-rerun-muted {
  color: var(--t2);
}

.tc-rerun-sub {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.tc-rerun-danger {
  color: var(--r);
  font-size: var(--fs-12, 12px);
}

.tc-rerun-error {
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm, 6px);
  background: color-mix(in srgb, var(--r) 10%, transparent);
  color: var(--r);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}
</style>
