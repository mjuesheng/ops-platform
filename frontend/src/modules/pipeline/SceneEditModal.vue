<script setup lang="ts">
/**
 * 场景创建/编辑弹窗（迁移自旧 openCreateSceneModal/openEditSceneModal/createScene/updateScene）。
 * scene 为空时创建，否则编辑；成功通过 saved 事件通知父级刷新列表。
 */
import { computed, ref, watch } from 'vue';
import { NButton, NForm, NFormItem, NInput, NModal } from 'naive-ui';
import { createTestScene, updateTestScene, legacyErrorText } from '../../api/pipeline';
import type { SceneRow } from './sceneWorkspaceModel';

const show = defineModel<boolean>('show', { default: false });
const props = defineProps<{ scene: SceneRow | null }>();
const emit = defineEmits<{ saved: [{ mode: 'create' | 'edit'; sceneId: number | string | null }] }>();

const name = ref('');
const icon = ref('🎯');
const sort = ref('0');
const description = ref('');
const submitting = ref(false);
const errorMessage = ref('');

const isEdit = computed(() => Boolean(props.scene && props.scene.id !== undefined));
const title = computed(() => (isEdit.value ? '编辑测试场景' : '创建测试场景'));
const submitLabel = computed(() => (isEdit.value ? '保存' : '创建'));

function reset(): void {
  const scene = props.scene;
  name.value = scene?.name || '';
  icon.value = scene?.icon || '🎯';
  sort.value = scene?.sort !== undefined && scene?.sort !== null ? String(scene.sort) : '0';
  description.value = scene?.description || '';
  errorMessage.value = '';
  submitting.value = false;
}

watch(
  [show, () => props.scene],
  ([visible]) => {
    if (visible) reset();
  },
  { immediate: true },
);

function notify(message: string, type: 'error' | 'success' | 'info' = 'info'): void {
  window.showToast?.(message, type);
}

function close(): void {
  if (submitting.value) return;
  show.value = false;
}

async function submit(): Promise<void> {
  if (submitting.value) return;
  const trimmedName = name.value.trim();
  if (!trimmedName) {
    errorMessage.value = '请输入场景名称';
    notify('请输入场景名称', 'error');
    return;
  }
  errorMessage.value = '';
  const payload = {
    name: trimmedName,
    icon: icon.value.trim() || '🎯',
    description: description.value.trim(),
    sort: parseInt(sort.value, 10) || 0,
  };
  submitting.value = true;
  try {
    const result = isEdit.value
      ? await updateTestScene(props.scene!.id, payload)
      : await createTestScene(payload);
    if (result.success) {
      notify(isEdit.value ? '场景更新成功' : '场景创建成功', 'success');
      const sceneId = isEdit.value ? props.scene!.id : null;
      submitting.value = false;
      show.value = false;
      emit('saved', { mode: isEdit.value ? 'edit' : 'create', sceneId });
      return;
    }
    const text = `${isEdit.value ? '更新失败' : '创建失败'}: ${legacyErrorText(result) || '未知错误'}`;
    errorMessage.value = text;
    notify(text, 'error');
  } catch (e: unknown) {
    const text = `${isEdit.value ? '更新失败' : '创建失败'}: ${e instanceof Error ? e.message : String(e)}`;
    errorMessage.value = text;
    notify(text, 'error');
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    :title="title"
    :mask-closable="false"
    :closable="!submitting"
    class="scene-edit-modal"
    style="width: 480px; max-width: 94vw"
  >
    <NForm label-placement="top" class="scene-edit-form">
      <NFormItem label="场景名称 *">
        <NInput
          v-model:value="name"
          placeholder="如：TL5稳定性专项"
          :input-props="{ id: 'scene-name' }"
          @keyup.enter="submit"
        />
      </NFormItem>
      <div class="scene-edit-row">
        <NFormItem label="图标" class="scene-edit-row-icon">
          <NInput
            v-model:value="icon"
            placeholder="emoji图标"
            :input-props="{ id: 'scene-icon' }"
          />
        </NFormItem>
        <NFormItem label="排序" class="scene-edit-row-sort">
          <NInput
            v-model:value="sort"
            placeholder="0"
            :input-props="{ id: 'scene-sort' }"
          />
        </NFormItem>
      </div>
      <NFormItem label="描述">
        <NInput
          v-model:value="description"
          type="textarea"
          placeholder="场景描述..."
          :autosize="{ minRows: 3, maxRows: 6 }"
          :input-props="{ id: 'scene-desc' }"
        />
      </NFormItem>
      <div v-if="errorMessage" class="scene-edit-error" role="alert">{{ errorMessage }}</div>
    </NForm>
    <template #footer>
      <div class="scene-edit-footer">
        <NButton :disabled="submitting" @click="close">取消</NButton>
        <NButton type="primary" :loading="submitting" @click="submit">{{ submitLabel }}</NButton>
      </div>
    </template>
  </NModal>
</template>

<style scoped>
.scene-edit-form {
  --sc-edit-gap-8: 8px;
}
.scene-edit-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--sc-edit-gap-8, 8px);
}
.scene-edit-row-icon,
.scene-edit-row-sort {
  min-width: 0;
}
.scene-edit-error {
  font-size: var(--sc-edit-fs-12, 12px);
  color: var(--r);
  padding: 4px 0;
}
.scene-edit-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--sc-edit-gap-8, 8px);
}
</style>
