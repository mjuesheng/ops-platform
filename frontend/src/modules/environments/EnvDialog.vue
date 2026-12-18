<script setup lang="ts">
/**
 * 环境管理页通用弹窗容器：普通遮罩层弹窗（z-index 1900，低于 naive-ui 浮层 2000），
 * 避免弹窗内下拉菜单被原生 <dialog> top-layer 遮挡；保留 <dialog> 标签以兼容既有
 * dialog 后代样式选择器。支持 Escape 关闭、点击遮罩关闭、Tab 焦点圈定与焦点归还。
 * 可通过 teleport 属性渲染到 body（用于需要跨页打开的升级弹窗）。
 */
import { onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue';
import { X } from 'lucide-vue-next';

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
const panelRef = useTemplateRef<HTMLDivElement>('panelRef');

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let lastActive: HTMLElement | null = null;
let listening = false;

function requestClose() {
  if (props.closable) emit('close');
}

function focusables(): HTMLElement[] {
  const panel = panelRef.value;
  if (!panel) return [];
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    requestClose();
    return;
  }
  if (event.key !== 'Tab') return;
  const panel = panelRef.value;
  if (!panel) return;
  const items = focusables();
  if (items.length === 0) {
    event.preventDefault();
    panel.focus();
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  const inside = active instanceof Node && panel.contains(active);
  if (event.shiftKey) {
    if (!inside || active === first || active === panel) {
      event.preventDefault();
      last.focus();
    }
  } else if (!inside || active === last) {
    event.preventDefault();
    first.focus();
  }
}

function start() {
  if (listening) return;
  listening = true;
  lastActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.addEventListener('keydown', onKeydown);
  panelRef.value?.focus();
}

function stop() {
  if (!listening) return;
  listening = false;
  document.removeEventListener('keydown', onKeydown);
  const target = lastActive;
  lastActive = null;
  if (target && target.isConnected) target.focus();
}

onMounted(() => {
  if (props.open) start();
});
watch(
  () => props.open,
  (open) => {
    if (open) start();
    else stop();
  },
  { flush: 'post' },
);
onBeforeUnmount(stop);

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogRef.value) requestClose();
}
</script>

<template>
  <Teleport to="body" :disabled="!teleport">
    <dialog
      ref="dialogRef"
      :open="open"
      class="env-dialog"
      role="dialog"
      aria-modal="true"
      :aria-label="label || title"
      @click="onBackdropClick"
    >
      <div
        ref="panelRef"
        class="env-dialog-panel"
        tabindex="-1"
        :style="width ? { width } : undefined"
      >
        <header class="env-dialog-head">
          <h2 class="env-dialog-title">{{ title }}</h2>
          <button
            v-if="closable"
            type="button"
            class="env-dialog-close"
            aria-label="关闭"
            @click="requestClose"
          >
            <X :size="16" aria-hidden="true" />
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
  position: fixed;
  inset: 0;
  z-index: 1900;
  display: flex;
  align-items: center;
  justify-content: center;
  width: auto;
  height: auto;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: var(--overlay);
  color: var(--t1);
  box-shadow: none;
  overflow: hidden;
  overscroll-behavior: contain;
}
.env-dialog:not([open]) {
  display: none;
}
.env-dialog-panel {
  display: flex;
  flex-direction: column;
  width: min(680px, calc(100vw - 32px));
  max-height: calc(100vh - 48px);
  border: 1px solid var(--bd);
  border-radius: var(--radius, 12px);
  background: var(--surface-solid);
  color: var(--t1);
  overflow: hidden;
  box-shadow: 0 8px 32px var(--overlay);
}
.env-dialog-panel:focus {
  outline: none;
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
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius, 6px);
  background: transparent;
  color: var(--t2);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
}
.env-dialog-close:hover {
  background: var(--hover-bg);
  color: var(--t1);
}
.env-dialog-close:active {
  background: var(--env-press-bg);
  color: var(--t1);
  transform: translateY(1px);
}
.env-dialog-close:focus-visible {
  outline: 2px solid var(--c);
  outline-offset: 1px;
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
