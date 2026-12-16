<script setup lang="ts">
import { computed } from 'vue';
import { NButton, NSelect, NTag } from 'naive-ui';
import { PLAN_GRID_YEARS } from './planGridModel';

const props = defineProps<{
  year: number;
  dirty: boolean;
  saving: boolean;
  loading: boolean;
  savedAt: string;
  canMerge: boolean;
  canSplit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  rowCount: number;
  columnCount: number;
  selectionText: string;
}>();

const emit = defineEmits<{
  merge: [];
  split: [];
  'insert-row-above': [];
  'insert-row-below': [];
  'delete-row': [];
  'insert-col-left': [];
  'insert-col-right': [];
  'delete-col': [];
  undo: [];
  redo: [];
  save: [];
  'update:year': [value: number];
}>();

const yearOptions = computed(() =>
  PLAN_GRID_YEARS.map((value) => ({ label: `${value} 年`, value })));
</script>

<template>
  <div class="tp-grid-toolbar">
    <div class="tp-grid-toolbar-left" role="group" aria-label="表格编辑操作">
      <NButton
        size="small"
        data-action="merge"
        :disabled="!props.canMerge"
        @click="emit('merge')"
      >合并单元格</NButton>
      <NButton
        size="small"
        data-action="split"
        :disabled="!props.canSplit"
        @click="emit('split')"
      >拆分单元格</NButton>
      <span class="tp-grid-divider" aria-hidden="true"></span>
      <NButton
        size="small"
        data-action="insert-row-above"
        @click="emit('insert-row-above')"
      >上方插入行</NButton>
      <NButton
        size="small"
        data-action="insert-row-below"
        @click="emit('insert-row-below')"
      >下方插入行</NButton>
      <NButton
        size="small"
        data-action="delete-row"
        :disabled="props.rowCount <= 1"
        @click="emit('delete-row')"
      >删除行</NButton>
      <span class="tp-grid-divider" aria-hidden="true"></span>
      <NButton
        size="small"
        data-action="insert-col-left"
        @click="emit('insert-col-left')"
      >左侧插入列</NButton>
      <NButton
        size="small"
        data-action="insert-col-right"
        @click="emit('insert-col-right')"
      >右侧插入列</NButton>
      <NButton
        size="small"
        data-action="delete-col"
        :disabled="props.columnCount <= 1"
        @click="emit('delete-col')"
      >删除列</NButton>
      <span class="tp-grid-divider" aria-hidden="true"></span>
      <NButton
        size="small"
        data-action="undo"
        :disabled="!props.canUndo"
        @click="emit('undo')"
      >撤销</NButton>
      <NButton
        size="small"
        data-action="redo"
        :disabled="!props.canRedo"
        @click="emit('redo')"
      >重做</NButton>
    </div>
    <div class="tp-grid-toolbar-right">
      <span class="tp-grid-field">
        <span class="tp-grid-field-label">年份</span>
        <NSelect
          :value="props.year"
          :options="yearOptions"
          size="small"
          class="tp-grid-year-select"
          aria-label="计划年份"
          :disabled="props.loading || props.saving"
          @update:value="emit('update:year', $event)"
        />
      </span>
      <span class="tp-grid-save-state" role="status" aria-live="polite">
        <NTag v-if="props.dirty" type="warning" size="small" data-testid="dirty-tag">未保存</NTag>
        <NTag v-else-if="props.savedAt" type="success" size="small" data-testid="saved-tag">已保存 {{ props.savedAt }}</NTag>
      </span>
      <NButton
        type="primary"
        size="small"
        data-action="save"
        :loading="props.saving"
        :disabled="props.loading || props.saving"
        :title="props.dirty ? '保存当前修改' : '保存当前表格'"
        @click="emit('save')"
      >{{ props.saving ? '保存中…' : '保存' }}</NButton>
    </div>
  </div>
  <div class="tp-grid-meta">
    <span>{{ props.rowCount }} 行 × {{ props.columnCount }} 列</span>
    <span v-if="props.selectionText">选区 {{ props.selectionText }}</span>
    <span class="tp-grid-hint">
      双击单元格编辑；单击后按住 Shift 点击或拖动可框选；合并时会自动扩展选区覆盖已有合并块
    </span>
  </div>
</template>

<style scoped>
.tp-grid-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex: none;
}
.tp-grid-toolbar-left,
.tp-grid-toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.tp-grid-divider {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: var(--bd);
}
.tp-grid-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.tp-grid-save-state {
  display: inline-flex;
  align-items: center;
  min-height: 28px;
}
.tp-grid-field-label {
  font-size: 12px;
  color: var(--t2);
}
.tp-grid-year-select {
  width: 96px;
}
.tp-grid-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  margin-top: 8px;
  font-size: 12px;
  color: var(--t2);
  line-height: 1.6;
  flex: none;
}
.tp-grid-hint {
  color: var(--t2);
  opacity: 0.9;
}
</style>
