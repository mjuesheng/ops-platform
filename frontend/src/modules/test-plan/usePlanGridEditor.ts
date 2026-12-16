import { computed, ref, shallowRef } from 'vue';
import {
  MAX_COLUMN_COUNT,
  MAX_ROW_COUNT,
  PLAN_GRID_YEARS,
  createDefaultGridDoc,
  deleteColumn,
  deleteRow,
  expandSelectionToMerges,
  findMergeAt,
  getCellText,
  insertColumns,
  insertRows,
  isInBounds,
  mergeSelection,
  normalizeGridDoc,
  normalizeSelection,
  resolveAnchor,
  selectionArea,
  setCellText,
  splitCell,
  type GridDoc,
  type GridSelection,
} from './planGridModel';

export const PLAN_GRID_API = '/api/test-plan/grid';
export const PLAN_GRID_YEAR_KEY = 'tp-grid-year';
const HISTORY_LIMIT = 50;

function readSavedYear(fallback: number): number {
  try {
    const raw = localStorage.getItem(PLAN_GRID_YEAR_KEY);
    const value = Number(raw);
    if (PLAN_GRID_YEARS.includes(value)) return value;
  } catch (_) { /* 浏览器禁用 localStorage 时忽略 */ }
  return fallback;
}

function rememberYear(value: number) {
  try {
    localStorage.setItem(PLAN_GRID_YEAR_KEY, String(value));
  } catch (_) { /* 浏览器禁用 localStorage 时忽略 */ }
}

interface PlanGridPayload {
  success?: boolean;
  grid?: unknown;
  year?: number;
  updated_at?: string | null;
  updated_by?: string | null;
  error?: string;
  detail?: string;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * 整体表格编辑器状态机：
 *  - 文档用 shallowRef（每次操作返回新对象，避免深响应代理大对象）；
 *  - 历史记录保存不可变文档快照（最多 50 步）；
 *  - dirty 通过比较当前文档与上次保存快照得出，不做额外标记位维护；
 *  - 所有结构操作都通过 recordPast() 落入历史栈；
 *  - 选中的年份记在 localStorage，切页签/刷新后回到同一年。 */
export function usePlanGridEditor(initialYear = new Date().getFullYear()) {
  const doc = shallowRef<GridDoc>(createDefaultGridDoc());
  const year = ref(readSavedYear(initialYear));
  const loading = ref(false);
  const saving = ref(false);
  const error = ref('');
  const savedAt = ref('');
  const savedSnapshot = ref(JSON.stringify(doc.value));

  const historyPast = shallowRef<GridDoc[]>([]);
  const historyFuture = shallowRef<GridDoc[]>([]);

  const selection = ref<GridSelection>({ r1: 0, c1: 0, r2: 0, c2: 0 });
  const selectionAnchor = ref({ r: 0, c: 0 });
  const editing = ref<{ r: number; c: number } | null>(null);
  const editingText = ref('');

  const dirty = computed(() => JSON.stringify(doc.value) !== savedSnapshot.value);
  const canUndo = computed(() => historyPast.value.length > 0);
  const canRedo = computed(() => historyFuture.value.length > 0);
  const mergeTarget = computed(() => expandSelectionToMerges(doc.value, selection.value));
  const canMerge = computed(() => {
    const target = mergeTarget.value;
    if (selectionArea(target) < 2) return false;
    if (!isInBounds(doc.value, target.r1, target.c1) || !isInBounds(doc.value, target.r2, target.c2)) return false;
    return !doc.value.merges.some((merge) =>
      merge.r1 === target.r1 && merge.c1 === target.c1 && merge.r2 === target.r2 && merge.c2 === target.c2);
  });
  const canSplit = computed(() => {
    const s = normalizeSelection(selection.value);
    return findMergeAt(doc.value, s.r1, s.c1) !== null;
  });

  function clampSelectionToDoc() {
    const maxR = doc.value.rowCount - 1;
    const maxC = doc.value.columns.length - 1;
    const current = normalizeSelection(selection.value);
    const r1 = clamp(current.r1, 0, maxR);
    const r2 = clamp(current.r2, 0, maxR);
    const c1 = clamp(current.c1, 0, maxC);
    const c2 = clamp(current.c2, 0, maxC);
    selection.value = normalizeSelection({ r1, c1, r2, c2 });
    selectionAnchor.value = {
      r: clamp(selectionAnchor.value.r, 0, maxR),
      c: clamp(selectionAnchor.value.c, 0, maxC),
    };
  }

  function collapseSelection(r: number, c: number) {
    const maxR = doc.value.rowCount - 1;
    const maxC = doc.value.columns.length - 1;
    const next = { r: clamp(r, 0, maxR), c: clamp(c, 0, maxC) };
    selectionAnchor.value = next;
    selection.value = { r1: next.r, c1: next.c, r2: next.r, c2: next.c };
  }

  function recordPast(next: GridDoc) {
    const past = [...historyPast.value, doc.value];
    if (past.length > HISTORY_LIMIT) past.shift();
    historyPast.value = past;
    historyFuture.value = [];
    doc.value = next;
    editing.value = null;
    clampSelectionToDoc();
  }

  async function readJson(resp: Response): Promise<PlanGridPayload> {
    return (await resp.json().catch(() => ({}))) as PlanGridPayload;
  }

  function describeError(data: PlanGridPayload, status: number): string {
    return data.detail || data.error || `HTTP ${status}`;
  }

  async function load(targetYear = year.value, options?: { force?: boolean }): Promise<boolean> {
    if (dirty.value && !options?.force) {
      const confirmed = typeof window !== 'undefined' && typeof window.confirm === 'function'
        ? window.confirm('当前表格有未保存的修改，切换/刷新后会丢失，是否继续？')
        : true;
      if (!confirmed) return false;
    }
    loading.value = true;
    error.value = '';
    try {
      const resp = await fetch(`${PLAN_GRID_API}?year=${encodeURIComponent(String(targetYear))}`, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin',
      });
      const data = await readJson(resp);
      if (!resp.ok || data.success === false) throw new Error(describeError(data, resp.status));
      const next = data.grid != null ? normalizeGridDoc(data.grid) : createDefaultGridDoc();
      doc.value = next;
      savedSnapshot.value = JSON.stringify(next);
      historyPast.value = [];
      historyFuture.value = [];
      editing.value = null;
      editingText.value = '';
      year.value = targetYear;
      rememberYear(targetYear);
      savedAt.value = formatTime(data.updated_at);
      selectionAnchor.value = { r: 0, c: 0 };
      selection.value = { r1: 0, c1: 0, r2: 0, c2: 0 };
      return true;
    } catch (e) {
      error.value = `加载整体表格失败：${e instanceof Error ? e.message : String(e)}`;
      return false;
    } finally {
      loading.value = false;
    }
  }

  async function save(): Promise<boolean> {
    if (saving.value) return false;
    saving.value = true;
    error.value = '';
    try {
      const payload = normalizeGridDoc(doc.value);
      const resp = await fetch(PLAN_GRID_API, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ year: year.value, grid: payload }),
      });
      const data = await readJson(resp);
      if (!resp.ok || data.success === false) throw new Error(describeError(data, resp.status));
      // 保存后以服务端规范化后的文档为准
      doc.value = payload;
      savedSnapshot.value = JSON.stringify(payload);
      savedAt.value = formatTime(data.updated_at) || new Date().toLocaleString('zh-CN', { hour12: false });
      return true;
    } catch (e) {
      error.value = `保存整体表格失败：${e instanceof Error ? e.message : String(e)}`;
      return false;
    } finally {
      saving.value = false;
    }
  }

  async function setYear(nextYear: number) {
    if (!Number.isInteger(nextYear) || nextYear === year.value) return false;
    return load(nextYear);
  }

  function selectCell(r: number, c: number, extend = false) {
    if (!isInBounds(doc.value, r, c)) return;
    // 点击/框选其它单元格前先提交正在编辑的内容，避免 blur 晚于选中导致输入丢失
    if (editing.value) commitEdit();
    if (extend) {
      const anchor = selectionAnchor.value;
      selection.value = normalizeSelection({ r1: anchor.r, c1: anchor.c, r2: r, c2: c });
      return;
    }
    // 单击合并单元格时选中整个合并区域，与常见表格软件的选中反馈一致
    const merge = findMergeAt(doc.value, r, c);
    if (merge) {
      selectionAnchor.value = { r: merge.r1, c: merge.c1 };
      selection.value = { r1: merge.r1, c1: merge.c1, r2: merge.r2, c2: merge.c2 };
      return;
    }
    selectionAnchor.value = { r, c };
    selection.value = { r1: r, c1: c, r2: r, c2: c };
  }

  function startEdit(r: number, c: number) {
    if (!isInBounds(doc.value, r, c)) return;
    const anchor = resolveAnchor(doc.value, r, c);
    selectCell(anchor.r, anchor.c);
    editing.value = { ...anchor };
    editingText.value = getCellText(doc.value, anchor.r, anchor.c);
  }

  function updateEditingText(value: string) {
    editingText.value = value;
  }

  function commitEdit() {
    if (!editing.value) return;
    const target = { ...editing.value };
    const next = setCellText(doc.value, target.r, target.c, editingText.value);
    editing.value = null;
    editingText.value = '';
    if (next !== doc.value) recordPast(next);
  }

  function cancelEdit() {
    editing.value = null;
    editingText.value = '';
  }

  function mergeCells() {
    const target = mergeTarget.value;
    const next = mergeSelection(doc.value, selection.value);
    if (next === doc.value) return;
    recordPast(next);
    selectionAnchor.value = { r: target.r1, c: target.c1 };
    selection.value = { r1: target.r1, c1: target.c1, r2: target.r2, c2: target.c2 };
  }

  function splitCells() {
    const s = normalizeSelection(selection.value);
    const anchor = resolveAnchor(doc.value, s.r1, s.c1);
    const next = splitCell(doc.value, anchor.r, anchor.c);
    if (next === doc.value) return;
    recordPast(next);
    collapseSelection(anchor.r, anchor.c);
  }

  function insertRowAbove() {
    const at = selection.value.r1;
    const next = insertRows(doc.value, at, 1);
    if (next === doc.value) return;
    recordPast(next);
    collapseSelection(at, selection.value.c1);
  }

  function insertRowBelow() {
    const at = selection.value.r2 + 1;
    const next = insertRows(doc.value, at, 1);
    if (next === doc.value) return;
    recordPast(next);
    collapseSelection(at, selection.value.c1);
  }

  function deleteCurrentRow() {
    const at = selection.value.r1;
    const next = deleteRow(doc.value, at);
    if (next === doc.value) return;
    recordPast(next);
    collapseSelection(Math.min(at, next.rowCount - 1), selection.value.c1);
  }

  function insertColumnLeft() {
    const at = selection.value.c1;
    const next = insertColumns(doc.value, at, 1);
    if (next === doc.value) return;
    recordPast(next);
    collapseSelection(selection.value.r1, at);
  }

  function insertColumnRight() {
    const at = selection.value.c2 + 1;
    const next = insertColumns(doc.value, at, 1);
    if (next === doc.value) return;
    recordPast(next);
    collapseSelection(selection.value.r1, at);
  }

  function deleteCurrentColumn() {
    const at = selection.value.c1;
    const next = deleteColumn(doc.value, at);
    if (next === doc.value) return;
    recordPast(next);
    collapseSelection(selection.value.r1, Math.min(at, next.columns.length - 1));
  }

  function undo() {
    const past = historyPast.value;
    if (!past.length) return;
    const previous = past[past.length - 1];
    historyPast.value = past.slice(0, -1);
    historyFuture.value = [doc.value, ...historyFuture.value];
    doc.value = previous;
    editing.value = null;
    clampSelectionToDoc();
  }

  function redo() {
    const future = historyFuture.value;
    if (!future.length) return;
    const next = future[0];
    historyFuture.value = future.slice(1);
    historyPast.value = [...historyPast.value, doc.value];
    doc.value = next;
    editing.value = null;
    clampSelectionToDoc();
  }

  function clearError() {
    error.value = '';
  }

  return {
    // state
    doc,
    year,
    loading,
    saving,
    error,
    savedAt,
    savedSnapshot,
    dirty,
    canUndo,
    canRedo,
    canMerge,
    canSplit,
    mergeTarget,
    selection,
    selectionAnchor,
    editing,
    editingText,
    // actions
    load,
    save,
    setYear,
    selectCell,
    startEdit,
    updateEditingText,
    commitEdit,
    cancelEdit,
    mergeCells,
    splitCells,
    insertRowAbove,
    insertRowBelow,
    deleteCurrentRow,
    insertColumnLeft,
    insertColumnRight,
    deleteCurrentColumn,
    undo,
    redo,
    clearError,
    limits: { maxRows: MAX_ROW_COUNT, maxColumns: MAX_COLUMN_COUNT },
  };
}
