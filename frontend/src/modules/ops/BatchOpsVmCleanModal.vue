/**
 * 批量操作-残留虚拟机清理子弹窗：关键词（每行一个）、精确/模糊匹配、关机/回收站/擦除与分组限定。
 * 预览 confirm=false；执行 confirm=true 前二次确认。文案与旧 batch-ops 保持一致。
 */
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NButton, NCheckbox, NInput, NModal, useDialog, useMessage } from 'naive-ui';
import type { EnvRecord } from '../../api/environments';
import { batchOpsVmClean } from '../../api/batchOps';
import { ApiError, fieldText } from '../../api/client';
import { VM_CLEAN_DEFAULT_NAMES, envIp, nonHciScpIps, renderVmCleanResult } from './batchOpsModel';

const showModel = defineModel<boolean>('show', { default: false });
const props = defineProps<{ envs: EnvRecord[] }>();
const message = useMessage();
const dialog = useDialog();

const namesText = ref(VM_CLEAN_DEFAULT_NAMES.join('\n'));
const exact = ref(false);
const powerOff = ref(true);
const purge = ref(false);
const erase = ref(false);
const group = ref('');
const busy = ref(false);
const previewVisible = ref(false);
const previewText = ref('');

const envIps = computed(() => props.envs.map((env) => envIp(env)).filter(Boolean));
const nonHciList = computed(() => nonHciScpIps(props.envs));

watch(showModel, (visible) => {
  if (!visible) return;
  namesText.value = VM_CLEAN_DEFAULT_NAMES.join('\n');
  exact.value = false;
  powerOff.value = true;
  purge.value = false;
  erase.value = false;
  group.value = '';
  busy.value = false;
  previewVisible.value = false;
  previewText.value = '';
});

function parseNames(): string[] {
  return namesText.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
}

async function runClean(confirm: boolean): Promise<void> {
  const names = parseNames();
  if (names.length === 0) {
    message.error('请输入至少一个虚拟机名称');
    return;
  }
  if (envIps.value.length === 0) {
    message.error('请先选择目标环境');
    return;
  }
  busy.value = true;
  previewVisible.value = true;
  previewText.value = confirm ? '正在执行清理...' : '正在预览...';
  try {
    const data = await batchOpsVmClean({
      env_ips: [...envIps.value],
      vm_names: names,
      group: group.value.trim(),
      exact: exact.value,
      power_off: powerOff.value,
      purge: purge.value,
      erase: erase.value,
      confirm,
    });
    previewText.value = renderVmCleanResult(data, names, exact.value);
    if (confirm) {
      message.success(`清理完成：命中 ${data.matched_count ?? 0}，删除 ${data.deleted_count ?? 0}`);
    }
  } catch (error) {
    if (error instanceof ApiError) {
      const detail = fieldText(error.payload, ['error']);
      previewText.value = `请求失败: ${detail || error.status}`;
      message.error(detail || '请求失败');
    } else {
      const detail = error instanceof Error ? error.message : String(error);
      previewText.value = `请求异常: ${detail}`;
      message.error(`请求异常: ${detail}`);
    }
  } finally {
    busy.value = false;
  }
}

function confirmExecute(): void {
  if (busy.value) return;
  if (parseNames().length === 0) {
    message.error('请输入至少一个虚拟机名称');
    return;
  }
  if (envIps.value.length === 0) {
    message.error('请先选择目标环境');
    return;
  }
  const content = purge.value
    ? '将从回收站彻底清除命中的虚拟机（不可恢复），确认执行？'
    : '将删除命中的虚拟机（进入回收站，可恢复），确认执行？';
  dialog.warning({
    title: '确认执行',
    content,
    positiveText: '确认',
    negativeText: '取消',
    onPositiveClick: () => {
      void runClean(true);
    },
  });
}
</script>

<template>
  <NModal
    v-model:show="showModel"
    preset="card"
    title="🧹 残留虚拟机清理"
    :style="{ width: '600px', maxWidth: 'calc(100vw - 32px)' }"
    :mask-closable="!busy"
  >
    <div id="bo-vmclean-modal" class="bo-vm-body">
      <label class="bo-vm-label">虚拟机名称（每行一个，默认模糊匹配）:</label>
      <NInput
        id="bo-vmclean-names"
        v-model:value="namesText"
        type="textarea"
        :rows="7"
        placeholder="输入虚拟机名称，每行一个"
      />
      <div class="bo-vm-checks">
        <NCheckbox id="bo-vmclean-exact" v-model:checked="exact">精确匹配名称</NCheckbox>
        <NCheckbox id="bo-vmclean-poweroff" v-model:checked="powerOff">开机态先自动关机</NCheckbox>
        <NCheckbox id="bo-vmclean-purge" v-model:checked="purge">从回收站彻底清除</NCheckbox>
        <NCheckbox id="bo-vmclean-erase" v-model:checked="erase">擦除磁盘数据（勾选彻底清除时生效）</NCheckbox>
      </div>
      <label class="bo-vm-label">限定分组（可选，精确匹配 groupname）:</label>
      <NInput id="bo-vmclean-group" v-model:value="group" placeholder="留空则不限分组" />
      <p class="bo-vm-target">目标环境: {{ envIps.length }} 台（{{ envIps.join('、') }}）</p>
      <p v-if="nonHciList.length > 0" class="bo-vm-warning">
        ⚠ 已选环境中有 {{ nonHciList.length }} 台非 HCI/SCP 环境，可能不支持该操作：{{ nonHciList.join('、') }}
      </p>
      <div v-if="previewVisible" id="bo-vmclean-preview" class="bo-vm-preview">
        <label class="bo-vm-label">预览结果:</label>
        <pre id="bo-vmclean-preview-body" class="bo-vm-preview-text">{{ previewText }}</pre>
      </div>
    </div>
    <template #footer>
      <div class="bo-modal-footer">
        <NButton :disabled="busy" @click="showModel = false">关闭</NButton>
        <NButton id="bo-vmclean-preview-btn" :disabled="busy" :loading="busy" @click="() => void runClean(false)">预览</NButton>
        <NButton id="bo-vmclean-exec-btn" type="error" :disabled="busy" :loading="busy" @click="confirmExecute">执行清理</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.bo-vm-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: var(--fs-13, 13px);
}
.bo-vm-label {
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}
.bo-vm-checks {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
}
.bo-vm-target,
.bo-vm-warning {
  margin: 0;
  color: var(--t);
  font-size: var(--fs-13, 13px);
}
.bo-vm-warning {
  color: var(--y);
  font-size: var(--fs-12, 12px);
}
.bo-vm-preview {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bo-vm-preview-text {
  margin: 0;
  max-height: 260px;
  overflow: auto;
  padding: 8px 10px;
  white-space: pre-wrap;
  color: var(--t);
  background: var(--surface-inset, var(--surface-2));
  border: 1px solid var(--border);
  border-radius: var(--radius);
  font-family: monospace;
  font-size: var(--fs-12, 12px);
}
.bo-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>

<style>
#bo-vmclean-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}
:root:not([data-theme='light']) #bo-vmclean-modal :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
