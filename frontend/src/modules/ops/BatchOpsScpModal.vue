/**
 * 批量操作-SCP 升级子弹窗：选择升级分支、展示非 SCP 警告与将要执行的命令。
 * 确认后由父组件写入命令并立即执行（沿用旧交互）。
 */
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NButton, NModal, NSelect, useMessage } from 'naive-ui';
import type { EnvRecord } from '../../api/environments';
import { SCP_BRANCHES, nonScpIps, scpCommand } from './batchOpsModel';

const showModel = defineModel<boolean>('show', { default: false });
const props = defineProps<{ envs: EnvRecord[] }>();
const emit = defineEmits<{ confirm: [branch: string] }>();
const message = useMessage();

const branch = ref(SCP_BRANCHES[0] || '');
const branchOptions = SCP_BRANCHES.map((item) => ({ label: item, value: item }));
const nonScpList = computed(() => nonScpIps(props.envs));
const previewCommand = computed(() => scpCommand(branch.value));

watch(showModel, (visible) => {
  if (visible) branch.value = SCP_BRANCHES[0] || '';
});

function onBranchChange(value: string | null): void {
  branch.value = value || '';
}

function confirm(): void {
  if (!branch.value) {
    message.error('请选择分支');
    return;
  }
  const chosen = branch.value;
  showModel.value = false;
  emit('confirm', chosen);
}
</script>

<template>
  <NModal
    v-model:show="showModel"
    preset="card"
    title="⬆ SCP 升级"
    :style="{ width: '480px', maxWidth: 'calc(100vw - 32px)' }"
  >
    <div id="bo-scp-modal" class="bo-scp-body">
      <label class="bo-scp-label">升级分支:</label>
      <NSelect id="bo-scp-branch" :value="branch" :options="branchOptions" @update:value="onBranchChange" />
      <p class="bo-scp-target">目标环境: {{ envs.length }} 台</p>
      <p v-if="nonScpList.length > 0" class="bo-scp-warning">
        ⚠ 已选环境中有 {{ nonScpList.length }} 台非 SCP 环境（auto_upgrade.py 可能不存在）：{{ nonScpList.join('、') }}
      </p>
      <p class="bo-scp-preview-label">将执行命令（升级过程会重启环境）:</p>
      <pre id="bo-scp-cmd-preview" class="bo-scp-preview">{{ previewCommand }}</pre>
    </div>
    <template #footer>
      <div class="bo-modal-footer">
        <NButton @click="showModel = false">取消</NButton>
        <NButton id="bo-scp-confirm-btn" type="primary" @click="confirm">确认升级</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.bo-scp-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: var(--fs-13, 13px);
}
.bo-scp-label,
.bo-scp-preview-label {
  margin: 0;
  color: var(--t2);
}
.bo-scp-target {
  margin: 0;
  color: var(--t);
}
.bo-scp-warning {
  margin: 0;
  color: var(--y);
  font-size: var(--fs-12, 12px);
}
.bo-scp-preview {
  margin: 0;
  padding: 8px 10px;
  white-space: pre-wrap;
  color: var(--t);
  background: var(--surface-inset, var(--surface-2));
  border: 1px solid var(--border);
  border-radius: var(--radius);
  font-family: monospace;
  font-size: var(--fs-13, 13px);
}
.bo-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>

<style>
#bo-scp-modal :is(.n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
}
:root:not([data-theme='light']) #bo-scp-modal :is(.n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
