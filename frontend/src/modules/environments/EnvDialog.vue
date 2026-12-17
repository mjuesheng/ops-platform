<script setup lang="ts">
/**
 * 环境管理页通用弹窗容器：原生 <dialog> 提供 top-layer / Escape / 焦点归还，
 * 可通过 teleport 属性渲染到 body（用于需要跨页打开的升级弹窗）。
 */
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    label?: string;
    width?: string;
    closable?: boolean;
    maskClosable?: boolean;
    teleport?: boolean;
  }>(),
  {
    label: '',
    width: '',
    closable: true,
    maskClosable: true,
    teleport: false,
  },
);

const emit = defineEmits<{ close: [] }>();
const dialogRef = useTemplateRef<HTMLDialogElement>('dialogRef');

function syncOpen() {
  const el = dialogRef.value;
  if (!el) return;
  if (props.open) {
    if (!el.open) el.showModal();
  } else if (el.open) {
    el.close();
  }
}

onMounted(syncOpen);
watch(() => props.open, syncOpen, { flush: 'post' });

function requestClose() {
  if (props.closable) emit('close');
}

function onCancel(event: Event) {
  event.preventDefault();
  requestClose();
}

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogRef.value) requestClose();
}

onBeforeUnmount(() => {
  const el = dialogRef.value;
  if (el?.open) el.close();
});
</script>

<template>
  <Teleport to="body" :disabled="!teleport">
    <dialog
      ref="dialogRef"
      class="env-dialog"
      :aria-label="label || title"
      :style="width ? { width } : undefined"
      @cancel="onCancel"
      @click="onBackdropClick"
    >
      <div class="env-dialog-panel">
        <header class="env-dialog-head">
          <h2 class="env-dialog-title">{{ title }}</h2>
          <button
            v-if="closable"
            type="button"
            class="env-dialog-close"
            aria-label="关闭"
            @click="requestClose"
          >
            ✕
          </button>
        </header>
        <div class="env-dialog-body">
          <slot />
        </div>
        <footer v-if="$slots.footer" class="env-dialog-foot">
          <slot name="footer" />
        </footer>
      </div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.env-dialog {
  padding: 0;
  margin: auto;
  border: 1px solid var(--bd);
  border-radius: var(--radius, 12px);
  background: var(--surface-solid);
  color: var(--t1);
  width: min(680px, calc(100vw - 32px));
  max-width: none;
  max-height: calc(100vh - 48px);
  overflow: hidden;
  box-shadow: 0 8px 32px var(--overlay);
}
.env-dialog::backdrop {
  background: var(--overlay);
}
.env-dialog-panel {
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 48px);
}
.env-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 16px 20px;
  border-bottom: 1px solid var(--bd);
}
.env-dialog-title {
  margin: 0;
  font-size: var(--env-modal-title-font, 16px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t1);
}
.env-dialog-close {
  border: none;
  background: transparent;
  color: var(--t2);
  font-size: var(--env-caption-font, 14px);
  line-height: 1;
  cursor: pointer;
  padding: 4px 6px;
  border-radius: var(--radius, 6px);
}
.env-dialog-close:hover {
  background: var(--hover-bg);
  color: var(--t1);
}
.env-dialog-body {
  padding: 16px 20px;
  overflow: auto;
  flex: 1;
  min-height: 0;
}
.env-dialog-foot {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  padding: 12px 20px;
  border-top: 1px solid var(--bd);
}
</style>
