<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { NAlert, NSpin } from 'naive-ui';
import PlanGridToolbar from './PlanGridToolbar.vue';
import PlanGridTable from './PlanGridTable.vue';
import { normalizeSelection } from './planGridModel';
import { usePlanGridEditor } from './usePlanGridEditor';

/**
 * 测试计划「整体表格」页签（Vue 模块）。
 * 通过 LegacyWidgets 的 <dfx-test-plan-grid> 挂到传统测试计划页面中，
 * 与旧 DFX / 个人月度 / 周计划三个页签并列；数据存 /api/test-plan/grid，不改变旧三表结构。
 */
const grid = usePlanGridEditor();
const {
  doc, year, loading, saving, error, savedAt, dirty,
  canUndo, canRedo, canMerge, canSplit,
  selection, editing, editingText,
} = grid;
const initialized = ref(false);

const selectionText = computed(() => {
  const s = normalizeSelection(selection.value);
  if (s.r1 === s.r2 && s.c1 === s.c2) return `R${s.r1 + 1}C${s.c1 + 1}`;
  return `R${s.r1 + 1}C${s.c1 + 1}–R${s.r2 + 1}C${s.c2 + 1}`;
});

async function onMountedLoad() {
  await grid.load(year.value, { force: true });
  initialized.value = true;
}

function onRefresh() {
  void grid.load(year.value);
}

function onBeforeUnload(event: BeforeUnloadEvent) {
  if (!dirty.value) return;
  event.preventDefault();
  event.returnValue = '';
}

// 旧页面切页签时会整块替换容器，用全局标记提醒用户在离开前保存
watch(dirty, (value) => {
  (window as unknown as { __tpGridDirty?: boolean }).__tpGridDirty = value;
});

function onSelect(payload: { r: number; c: number; extend: boolean }) {
  grid.selectCell(payload.r, payload.c, payload.extend);
}

function onStartEdit(payload: { r: number; c: number }) {
  grid.startEdit(payload.r, payload.c);
}

function onYearChange(value: number | null) {
  if (typeof value === 'number') void grid.setYear(value);
}

function onSave() {
  void grid.save();
}

onMounted(() => {
  window.addEventListener('test-plan-grid-refresh', onRefresh);
  window.addEventListener('beforeunload', onBeforeUnload);
  void onMountedLoad();
});

onBeforeUnmount(() => {
  window.removeEventListener('test-plan-grid-refresh', onRefresh);
  window.removeEventListener('beforeunload', onBeforeUnload);
  (window as unknown as { __tpGridDirty?: boolean }).__tpGridDirty = false;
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

    <div v-if="!initialized || loading" class="tp-grid-loading" role="status">
      <NSpin size="small" />
      <span>正在加载整体表格…</span>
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
  gap: 10px;
  min-width: 0;
}
.tp-grid-error {
  margin: 0;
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
