/**
 * SmartTable 的 Vue 渲染层（A1 纯 Vue 方案）
 *
 * ============ 为什么要重写渲染层 ============
 * 原 `smart-table.js` 的 render() 有 272 行，靠模板字符串拼 innerHTML，
 * 并用 `onclick="window['uid'].method()"` 走全局回调（14 处）。三个问题：
 *   1. 事件靠全局字符串回调，实例泄漏、无法静态检查
 *   2. innerHTML 重建整表，勾选态/滚动位置/输入焦点都会丢
 *   3. 单元格内容必须拼 HTML 字符串，XSS 只能靠人工 escHtml
 *
 * 本组件只负责**渲染**；筛选/排序/分页仍由数据层算好传进来，
 * 所以数据层金标准测试（src/common/dataLayer.test.ts）继续有效。
 *
 * ============ renderCell 新协议 ============
 * 旧：`(row, col, idx) => 'td 开标签...td 闭标签'`   带 td 标签的 HTML 字符串
 * 新：`(row, col, idx) => VNode | string`    只返回**格子内容**
 *
 * 存量 24 处配置可用 `legacyRenderCell` 适配，不用一次性全改。
 *
 * ============ 为什么单元格统一走 VNode ============
 * 表格内部不放任何 `template v-if 块` / `v-else`：Vue 的模板解析器在
 * table/tr/td 这类元素里遇到条件模板块容易和外面的标签配错，
 * 实测会报 `Invalid end tag`。统一在 JS 里算出 VNode 塞给
 * `component :is`，模板保持纯静态结构，就没有这个问题。
 */
<script setup lang="ts">
import { computed, h, type VNode } from 'vue';
import type { TableColumn } from '../composables/tableState';

// 列定义与状态层共用一份，避免 filterType 两边类型不一致
export type SmartTableColumn = TableColumn;

export type CellContent = VNode | string | null | undefined;
/** 渲染回调只依赖列 key；用宽松类型，允许页面传最小列对象 */
export type CellRenderer = (
  row: Record<string, unknown>,
  col: { key: string; [k: string]: unknown },
  index: number,
) => CellContent;

const props = withDefaults(
  defineProps<{
    columns: SmartTableColumn[];
    /** 已排好序、切好页的行 */
    rows: Record<string, unknown>[];
    /** 可见列 key（顺序即展示顺序；pinned 列会被重排到两端） */
    visibleColumns?: string[];
    renderCell: CellRenderer;
    showIndex?: boolean;
    /** 序号起点：服务端分页时用当前页偏移 */
    indexOffset?: number;
    emptyText?: string;
    pinnedLeftColumns?: string[];
    pinnedRightColumns?: string[];
    sortColumn?: string | null;
    sortDirection?: 'asc' | 'desc' | null;
    onToggleSort?: (key: string) => void;
    rowKey?: string | ((row: Record<string, unknown>) => string) | null;
  }>(),
  {
    visibleColumns: () => [],
    showIndex: true,
    indexOffset: 0,
    emptyText: '暂无数据',
    pinnedLeftColumns: () => [],
    pinnedRightColumns: () => [],
    sortColumn: null,
    sortDirection: null,
    onToggleSort: undefined,
    rowKey: null,
  },
);

/** 列顺序：pinnedLeft 在前、pinnedRight 在后，中间保持可见列原顺序 */
const orderedColumns = computed<SmartTableColumn[]>(() => {
  const visibleKeys = props.visibleColumns.length
    ? props.visibleColumns
    : props.columns.map((c) => c.key);
  const byKey = new Map(props.columns.map((c) => [c.key, c]));

  // 配置漂移时（可见列里有但 columns 里没有）跳过，不渲染幽灵列
  const pick = (keys: string[]): SmartTableColumn[] =>
    keys.map((k) => byKey.get(k)).filter((c): c is SmartTableColumn => !!c);

  const pinnedSet = new Set([...props.pinnedLeftColumns, ...props.pinnedRightColumns]);
  return [
    ...pick(props.pinnedLeftColumns.filter((k) => visibleKeys.includes(k))),
    ...pick(visibleKeys.filter((k) => !pinnedSet.has(k))),
    ...pick(props.pinnedRightColumns.filter((k) => visibleKeys.includes(k))),
  ];
});

const colSpan = computed(() => orderedColumns.value.length + (props.showIndex ? 1 : 0));

function ariaSort(col: SmartTableColumn): 'ascending' | 'descending' | 'none' {
  if (props.sortColumn !== col.key) return 'none';
  return props.sortDirection === 'asc' ? 'ascending' : 'descending';
}

function rowKeyOf(row: Record<string, unknown>, idx: number): string {
  const rk = props.rowKey;
  if (!rk) return String(idx);
  if (typeof rk === 'function') return String(rk(row) ?? idx);
  return String(row[rk] ?? idx);
}

/**
 * 算出单元格的 VNode。
 * - renderCell 返回 VNode：原样用
 * - 返回字符串/数字：包成文本节点（Vue 自动转义，不再需要手写 escHtml）
 * - 抛错：显示 ERR，不让整表崩掉
 */
function cellVNode(row: Record<string, unknown>, col: SmartTableColumn, idx: number): VNode {
  let content: CellContent;
  try {
    content = props.renderCell(row, col, props.indexOffset + idx);
  } catch (e) {
    console.error(`[SmartTable] renderCell error, col=${col.key}:`, e);
    return h('span', { class: 'st-cell-error' }, 'ERR');
  }
  if (content && typeof content === 'object') return content as VNode;
  return h('span', { class: 'st-cell-text' }, String(content ?? ''));
}

function thStyle(col: SmartTableColumn): Record<string, string | undefined> {
  return {
    width: col.width || 'auto',
    position: col.pinned ? 'sticky' : undefined,
  };
}

function tdStyle(col: SmartTableColumn): Record<string, string> | undefined {
  return col.pinned ? { position: 'sticky', right: '0' } : undefined;
}

defineExpose({ orderedColumns, cellVNode });
</script>

<template>
  <div class="dfx-st">
    <table class="data-table console-list">
      <thead
        style="position: sticky; top: 0; z-index: 5; background: var(--th-bg); box-shadow: 0 1px 0 var(--bd)"
      >
        <tr>
          <th v-if="showIndex" style="width: 50px; cursor: default">序号</th>
          <th
            v-for="col in orderedColumns"
            :key="col.key"
            scope="col"
            :data-col="col.key"
            :class="col.pinned ? 'st-pinned-col' : undefined"
            :aria-sort="col.sortable ? ariaSort(col) : undefined"
            :style="thStyle(col)"
          >
            <button
              v-if="col.sortable"
              type="button"
              class="st-sort"
              :aria-label="`按${col.label}排序`"
              @click="onToggleSort?.(col.key)"
            >
              <span class="st-sort-label">{{ col.label }}</span>
              <i class="caret-up"></i>
              <i class="caret-down"></i>
            </button>
            <span v-else class="st-sort-label">{{ col.label }}</span>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="rows.length === 0">
          <td :colspan="colSpan" class="empty">{{ emptyText }}</td>
        </tr>
        <tr v-for="(row, idx) in rows" :key="rowKeyOf(row, idx)" :data-row-key="rowKeyOf(row, idx)">
          <td v-if="showIndex" style="color: var(--t2)">{{ indexOffset + idx + 1 }}</td>
          <td
            v-for="col in orderedColumns"
            :key="col.key"
            :class="col.pinned ? 'st-pinned-col' : undefined"
            :style="tdStyle(col)"
          >
            <component :is="cellVNode(row, col, idx)" />
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.dfx-st {
  min-width: 0;
}
.st-cell-error {
  color: var(--r, #ef4444);
}
</style>
