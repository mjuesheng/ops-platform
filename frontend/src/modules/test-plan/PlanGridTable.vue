<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import {
  renderCellsByRow,
  type GridDoc,
  type GridRenderCell,
  type GridSelection,
} from './planGridModel';

const props = defineProps<{
  doc: GridDoc;
  selection: GridSelection;
  editing: { r: number; c: number } | null;
  editingText: string;
}>();

const emit = defineEmits<{
  select: [payload: { r: number; c: number; extend: boolean }];
  'start-edit': [payload: { r: number; c: number }];
  'editing-input': [value: string];
  'commit-edit': [];
  'cancel-edit': [];
}>();

const rows = computed<GridRenderCell[][]>(() => renderCellsByRow(props.doc));
const dragging = ref(false);
let editTextarea: HTMLTextAreaElement | null = null;

function setEditorRef(el: Element | ComponentPublicInstance | null) {
  editTextarea = el instanceof HTMLTextAreaElement ? el : null;
}

function isSelected(cell: GridRenderCell): boolean {
  const s = props.selection;
  const cellR2 = cell.r + cell.rowSpan - 1;
  const cellC2 = cell.c + cell.colSpan - 1;
  return cell.r <= s.r2 && cellR2 >= s.r1 && cell.c <= s.c2 && cellC2 >= s.c1;
}

function isEditingCell(cell: GridRenderCell): boolean {
  return !!props.editing && props.editing.r === cell.r && props.editing.c === cell.c;
}

function isSelectedColumn(index: number): boolean {
  const s = props.selection;
  return index >= s.c1 && index <= s.c2;
}

function onMouseDown(cell: GridRenderCell, event: MouseEvent) {
  if (event.button !== 0) return;
  emit('select', { r: cell.r, c: cell.c, extend: event.shiftKey });
  dragging.value = !event.shiftKey;
}

function onMouseEnter(cell: GridRenderCell) {
  if (dragging.value) emit('select', { r: cell.r, c: cell.c, extend: true });
}

function stopDragging() {
  dragging.value = false;
}

function onDoubleClick(cell: GridRenderCell, event: MouseEvent) {
  event.preventDefault();
  emit('start-edit', { r: cell.r, c: cell.c });
}

function autoGrowEditor(el: HTMLTextAreaElement) {
  if (!el.scrollHeight) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

function onInput(event: Event) {
  const el = event.target as HTMLTextAreaElement;
  emit('editing-input', el.value);
  autoGrowEditor(el);
}

function onEditorKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    emit('cancel-edit');
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    emit('commit-edit');
  }
}

watch(
  () => props.editing,
  async (value) => {
    if (!value) return;
    await nextTick();
    if (!editTextarea) return;
    autoGrowEditor(editTextarea);
    editTextarea.focus();
    editTextarea.select();
  },
);

onMounted(() => {
  window.addEventListener('mouseup', stopDragging);
});

onBeforeUnmount(() => {
  window.removeEventListener('mouseup', stopDragging);
});
</script>

<template>
  <div class="tp-grid-scroll" role="region" aria-label="DFX计划整体表格">
    <table class="tp-grid-table" aria-label="DFX计划整体表格">
      <colgroup>
        <col
          v-for="(column, index) in props.doc.columns"
          :key="index"
          :style="{ width: `${column.width}px` }"
        />
      </colgroup>
      <thead>
        <tr>
          <th
            v-for="(column, index) in props.doc.columns"
            :key="index"
            :data-col="index"
            scope="col"
            :class="{ 'is-col-selected': isSelectedColumn(index) }"
          >{{ column.label }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(cells, rowIndex) in rows" :key="rowIndex" :data-row="rowIndex">
          <td
            v-for="cell in cells"
            :key="`${cell.r}:${cell.c}`"
            :data-r="cell.r"
            :data-c="cell.c"
            :rowspan="cell.rowSpan > 1 ? cell.rowSpan : undefined"
            :colspan="cell.colSpan > 1 ? cell.colSpan : undefined"
            class="tp-grid-cell"
            :class="{
              'is-selected': isSelected(cell),
              'is-editing': isEditingCell(cell),
              'is-merged': cell.rowSpan > 1 || cell.colSpan > 1,
            }"
            @mousedown="onMouseDown(cell, $event)"
            @mouseenter="onMouseEnter(cell)"
            @dblclick="onDoubleClick(cell, $event)"
          >
            <textarea
              v-if="isEditingCell(cell)"
              :ref="setEditorRef"
              class="tp-grid-editor"
              :value="props.editingText"
              :aria-label="`编辑第 ${cell.r + 1} 行第 ${cell.c + 1} 列`"
              @input="onInput"
              @blur="emit('commit-edit')"
              @keydown="onEditorKeydown"
              @mousedown.stop
              @dblclick.stop
            ></textarea>
            <div v-else class="tp-grid-cell-text">{{ cell.text }}</div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.tp-grid-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--bd);
  border-radius: var(--platform-radius, var(--radius, 6px));
  background: var(--surface-solid, var(--panel));
  scrollbar-width: thin;
}
.tp-grid-table {
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  width: max-content;
  min-width: 100%;
  font-size: 13px;
  color: var(--t);
}
.tp-grid-table thead th {
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 8px 10px;
  background: var(--th-accent, var(--th-bg));
  color: var(--on-th-accent, var(--t));
  border-right: 1px solid var(--bd);
  border-bottom: 1px solid var(--bd);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  text-align: center;
  white-space: nowrap;
}
.tp-grid-table thead th:last-child {
  border-right: 0;
}
.tp-grid-table thead th.is-col-selected {
  background: color-mix(in srgb, var(--c, #3d86c6) 32%, var(--th-accent, var(--th-bg)));
  box-shadow: inset 0 -2px 0 var(--c, #3d86c6);
}
.tp-grid-cell {
  min-width: 64px;
  height: 38px;
  padding: 0;
  vertical-align: top;
  border-right: 1px solid var(--bd);
  border-bottom: 1px solid var(--bd);
  background: var(--surface-solid, var(--panel));
  cursor: cell;
  user-select: none;
  transition: background-color 0.12s ease;
}
.tp-grid-cell.is-merged {
  background: var(--surface-2, var(--hover-bg));
}
.tp-grid-cell:hover:not(.is-selected):not(.is-editing) {
  background: var(--hover-bg);
}
.tp-grid-cell.is-selected {
  background: color-mix(in srgb, var(--c, #3d86c6) 22%, var(--surface-solid, var(--panel)));
  box-shadow: inset 0 0 0 2px var(--c, #3d86c6);
  position: relative;
  z-index: 1;
}
.tp-grid-cell.is-editing {
  background: var(--surface-3, var(--surface-solid));
  box-shadow: inset 0 0 0 2px var(--c, #3d86c6);
  position: relative;
  z-index: 2;
}
.tp-grid-cell-text {
  min-height: 38px;
  padding: 7px 10px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tp-grid-editor {
  display: block;
  width: 100%;
  min-height: 38px;
  padding: 7px 10px;
  border: 0;
  outline: 0;
  resize: none;
  overflow: hidden;
  background: transparent;
  color: var(--t);
  font: inherit;
  line-height: 1.55;
  box-sizing: border-box;
  user-select: text;
}
</style>
