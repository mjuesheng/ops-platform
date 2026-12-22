<script setup lang="ts">
/**
 * 凭据「查看已保存 / 换新凭据」弹窗（原 settings.js 的 openReplaceCredential 与 showSavedSecretInDialog）。
 * 口径沿用旧实现：#cred-replace-dialog、#cred-replace-input 等锚点保留。
 */
import { NButton, NModal } from 'naive-ui';
import { Eye, EyeOff } from 'lucide-vue-next';
import { maskSecret } from './settingsModel';
import type { CredentialRow } from '../../api/settings';
import type { ReplaceDialogState } from './useCredentials';

const props = defineProps<{
  dialog: ReplaceDialogState;
  row?: CredentialRow | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'update-input', value: string): void;
  (e: 'toggle-show'): void;
  (e: 'verify'): void;
  (e: 'save'): void;
  (e: 'copy'): void;
}>();

function onShow(value: boolean): void {
  if (!value) emit('close');
}
</script>

<template>
  <n-modal
    :show="props.dialog.open"
    preset="card"
    style="width: 520px; max-width: 100%"
    :bordered="false"
    :mask-closable="true"
    @update:show="onShow"
  >
    <div id="cred-replace-dialog" class="cred-dialog">
      <h3 class="cred-dialog-title">{{ props.dialog.mode === 'view' ? '查看已保存的凭据' : '换新凭据' }}</h3>
      <p class="cred-dialog-sub">{{ props.row?.host || '(无地址)' }} · {{ props.row?.label || 'default' }}</p>
      <div id="cred-replace-body" class="cred-dialog-body">
        <template v-if="props.dialog.mode === 'view'">
          <p v-if="props.dialog.loading" class="cred-dialog-muted">读取中…</p>
          <p v-else-if="props.dialog.error" class="cred-dialog-error">{{ props.dialog.error }}</p>
          <template v-else>
            <code id="gitlab-secret-text" class="cred-secret-text">{{ props.dialog.showInput ? props.dialog.secret : maskSecret(props.dialog.secret) }}</code>
            <div class="cred-secret-actions">
              <n-button size="small" @click="emit('toggle-show')">
                {{ props.dialog.showInput ? '隐藏' : '显示全文' }}
              </n-button>
              <n-button size="small" @click="emit('copy')">复制</n-button>
            </div>
          </template>
        </template>
        <template v-else>
          <div class="cred-input-row">
            <input
              id="cred-replace-input"
              class="cred-input"
              :type="props.dialog.showInput ? 'text' : 'password'"
              placeholder="粘贴新凭据"
              :value="props.dialog.input"
              autocomplete="off"
              @input="emit('update-input', ($event.target as HTMLInputElement).value)"
            >
            <n-button size="small" @click="emit('toggle-show')">
              <template #icon>
                <Eye v-if="!props.dialog.showInput" :size="14" />
                <EyeOff v-else :size="14" />
              </template>
              {{ props.dialog.showInput ? '隐藏' : '显示' }}
            </n-button>
          </div>
          <p
            id="cred-replace-result"
            class="cred-replace-result"
            :class="{
              'is-green': props.dialog.resultColor === 'green',
              'is-red': props.dialog.resultColor === 'red',
            }"
          >{{ props.dialog.resultText }}</p>
        </template>
      </div>
      <div class="cred-dialog-footer">
        <n-button @click="emit('close')">关闭</n-button>
        <template v-if="props.dialog.mode === 'replace'">
          <n-button title="只验证，不保存" :loading="props.dialog.verifying" @click="emit('verify')">验证这份</n-button>
          <n-button type="primary" :loading="props.dialog.saving" @click="emit('save')">保存</n-button>
        </template>
      </div>
    </div>
  </n-modal>
</template>

<style scoped>
.cred-dialog {
  padding: 2px 4px;
}

.cred-dialog-title {
  margin: 0 0 6px;
  font-size: var(--fs-15, 15px);
  color: var(--t);
}

.cred-dialog-sub {
  margin: 0 0 14px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  word-break: break-all;
}

.cred-dialog-muted {
  margin: 0;
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}

.cred-dialog-error {
  margin: 0;
  color: var(--r);
  font-size: var(--fs-13, 13px);
}

.cred-secret-text {
  display: block;
  padding: 10px 12px;
  background: var(--surface-2);
  border-radius: var(--console-action-radius, 8px);
  font-family: var(--mono, monospace);
  font-size: var(--fs-12, 12px);
  word-break: break-all;
  color: var(--t);
}

.cred-secret-actions {
  display: flex;
  gap: 6px;
  margin-top: 10px;
}

.cred-input-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.cred-input {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t);
  font-size: var(--fs-13, 13px);
}

.cred-replace-result {
  margin: 10px 0 0;
  min-height: 18px;
  font-size: var(--fs-12, 12px);
  color: var(--t2);
}

.cred-replace-result.is-green {
  color: var(--g);
}

.cred-replace-result.is-red {
  color: var(--r);
}

.cred-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
</style>
