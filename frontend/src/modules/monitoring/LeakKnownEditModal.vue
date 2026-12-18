<script setup lang="ts">
/**
 * 标注为已知泄露编辑弹窗（迁移自 Web_UI/pages/monitor.js 的 openLeakKnownEditModal 等逻辑）。
 * 由父组件传入进程名/原因/TD 单号；保存成功后通知父组件刷新列表与实例缓存。
 */
import { ref, watch } from 'vue';
import { NButton, NModal, useMessage } from 'naive-ui';
import { addLeakKnownAnnotation } from '../../api/monitor';

const show = defineModel<boolean>('show', { default: false });
const props = withDefaults(
  defineProps<{
    process?: string;
    reason?: string;
    tdId?: string;
  }>(),
  { process: '', reason: '', tdId: '' },
);
const emit = defineEmits<{
  saved: [payload: { process: string; reason: string; tdId: string }];
}>();

const message = useMessage();

const pattern = ref('');
const reason = ref('');
const tdId = ref('');
const submitting = ref(false);

watch(show, (open) => {
  if (open) {
    pattern.value = props.process;
    reason.value = props.reason;
    tdId.value = props.tdId;
  }
});

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function submit(): Promise<void> {
  const name = pattern.value.trim();
  if (!name) {
    message.warning('进程名为空，无法标注');
    return;
  }
  if (submitting.value) return;
  submitting.value = true;
  try {
    const res = await addLeakKnownAnnotation(name, reason.value.trim(), tdId.value.trim());
    if (res.code === 0) {
      emit('saved', { process: name, reason: reason.value.trim(), tdId: tdId.value.trim() });
    } else {
      message.error(`标注失败: ${res.msg || '未知错误'}`);
    }
  } catch (err) {
    message.error(`标注失败: ${errorMessage(err)}`);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    title="标注为已知泄露"
    style="width: 480px"
    :mask-closable="true"
  >
    <div id="leak-known-edit-modal" class="lk-edit-body">
      <div class="lk-edit-row">
        <label class="lk-edit-label" for="leak-known-edit-pattern">进程名</label>
        <input
          id="leak-known-edit-pattern"
          v-model="pattern"
          class="lk-input lk-mono"
          type="text"
          placeholder="进程名"
          autocomplete="off"
        />
      </div>
      <div class="lk-edit-row">
        <label class="lk-edit-label" for="leak-known-edit-reason">标注原因</label>
        <input
          id="leak-known-edit-reason"
          v-model="reason"
          class="lk-input"
          type="text"
          placeholder="标注原因"
          autocomplete="off"
        />
      </div>
      <div class="lk-edit-row">
        <label class="lk-edit-label" for="leak-known-edit-tdid">TD 单号</label>
        <input
          id="leak-known-edit-tdid"
          v-model="tdId"
          class="lk-input"
          type="text"
          placeholder="TD 单号（可选）"
          autocomplete="off"
        />
      </div>
      <div class="lk-edit-actions">
        <NButton @click="show = false">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="submit">保存</NButton>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.lk-edit-body {
  --lk-radius-6: 6px;
  --lk-fs-12: 12px;
  --lk-fs-13: 13px;
  --lk-fw-600: 600;
}

.lk-edit-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.lk-edit-label {
  width: 72px;
  flex: none;
  font-size: var(--lk-fs-12);
  font-weight: var(--lk-fw-600);
  color: var(--t2);
  text-align: right;
}

.lk-input {
  flex: 1;
  min-width: 0;
  background: var(--bg2);
  color: var(--t);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-6);
  padding: 6px 10px;
  font-size: var(--lk-fs-13);
}

.lk-input:focus {
  outline: none;
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.lk-mono {
  font-family: monospace;
  font-size: var(--lk-fs-12);
}

.lk-edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}
</style>
