<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { NAlert, NSpin, useMessage } from 'naive-ui';
import PlanGridToolbar from './PlanGridToolbar.vue';
import PlanGridTable from './PlanGridTable.vue';
import { normalizeSelection } from './planGridModel';
import { usePlanGridEditor } from './usePlanGridEditor';

/**
 * DFX计划「整体表格」模块。
 * 通过 LegacyWidgets 的 <dfx-test-plan-page> 挂载到页面容器中，
 * 数据存 /api/test-plan/grid；旧 DFX/个人月度/周计划页签已下线。
 */
const message = useMessage();
const grid = usePlanGridEditor();
const {
  doc, year, loading, saving, error, savedAt, dirty,
  canUndo, canRedo, canMerge, canSplit,
  selection, editing, editingText,
} = grid;
const initialized = ref(false);
const loadFailed = ref(false);

const selectionText = computed(() => {
  const s = normalizeSelection(selection.value);
  if (s.r1 === s.r2 && s.c1 === s.c2) return `R${s.r1 + 1}C${s.c1 + 1}`;
  return `R${s.r1 + 1}C${s.c1 + 1}–R${s.r2 + 1}C${s.c2 + 1}`;
});

async function onMountedLoad() {
  const ok = await grid.load(year.value, { force: true });
  loadFailed.value = !ok;
  initialized.value = ok;
}

/** 供页面头部「刷新」调用；有未保存修改时先确认。 */
async function refresh() {
  const ok = await grid.load(year.value);
  if (ok) {
    loadFailed.value = false;
    initialized.value = true;
  }
}

defineExpose({ refresh });

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return;
  event.preventDefault();
  event.returnValue = '';
}

function onSelect(payload: { r: number; c: number; extend: boolean }) {
  grid.selectCell(payload.r, payload.c, payload.extend);
}

function onStartEdit(payload: { r: number; c: number }) {
  grid.startEdit(payload.r, payload.c);
}

function onYearChange(value: number | null) {
  if (typeof value === 'number') void grid.setYear(value);
}

async function onSave() {
  const saved = await grid.save();
  if (saved) message.success('保存成功');
  else message.error(grid.error.value || '保存失败');
}

onMounted(() => {
  window.addEventListener('beforeunload', onBeforeUnload);
  void onMountedLoad();
});

onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', onBeforeUnload);
});
</script>

<template>
  <article class="tp-grid-sheet" data-testid="test-plan-grid">
    <PlanGridToolbar
      :year="year"
      :dirty="dirty"
      :saving="saving"
      :loading="loading"
      :saved-at="savedAt"
      :can-merge="canMerge"
      :can-split="canSplit"
      :can-undo="canUndo"
      :can-redo="canRedo"
      :row-count="doc.rowCount"
      :column-count="doc.columns.length"
      :selection-text="selectionText"
      @merge="grid.mergeCells()"
      @split="grid.splitCells()"
      @insert-row-above="grid.insertRowAbove()"
      @insert-row-below="grid.insertRowBelow()"
      @delete-row="grid.deleteCurrentRow()"
      @insert-col-left="grid.insertColumnLeft()"
      @insert-col-right="grid.insertColumnRight()"
      @delete-col="grid.deleteCurrentColumn()"
      @undo="grid.undo()"
      @redo="grid.redo()"
      @save="onSave"
      @update:year="onYearChange"
    />

    <NAlert
      v-if="error"
      type="error"
      class="tp-grid-error"
      data-testid="grid-error"
      closable
      @close="grid.clearError()"
    >{{ error }}</NAlert>

    <div v-if="loadFailed" class="tp-grid-loading" role="alert">
      <span>表格加载失败，请点击右上角「刷新」重试。</span>
    </div>
    <div v-else-if="!initialized || loading" class="tp-grid-loading" role="status">
      <NSpin size="small" />
      <span>正在加载 DFX计划…</span>
    </div>
    <PlanGridTable
      v-else
      :doc="doc"
      :selection="selection"
      :editing="editing"
      :editing-text="editingText"
      @select="onSelect"
      @start-edit="onStartEdit"
      @editing-input="grid.updateEditingText($event)"
      @commit-edit="grid.commitEdit()"
      @cancel-edit="grid.cancelEdit()"
    />
  </article>
</template>

<style scoped>
.tp-grid-sheet {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 10px;
  min-width: 0;
  min-height: 0;
}
.tp-grid-error {
  margin: 0;
  flex: none;
}
.tp-grid-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px 12px;
  border: 1px dashed var(--bd);
  border-radius: var(--platform-radius, var(--radius, 6px));
  color: var(--t2);
  font-size: 13px;
}
</style>
