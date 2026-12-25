/**
 * 测试计划「整体表格」纯数据模型。
 *
 * 文档结构：
 *   {
 *     version: 1,
 *     columns: [{ label, width }],
 *     rowCount: number,
 *     cells: { "r:c": "内容" },
 *     merges: [{ r1, c1, r2, c2 }]
 *   }
 *
 * 约定：
 *  - merges 的坐标是闭区间（包含 r2/c2），r1<=r2、c1<=c2，矩形面积必须 >= 2 且互不重叠；
 *  - 合并区域内只有左上角（anchor）保存内容，其余被覆盖单元格不保存数据；
 *  - 所有操作都是纯函数，返回新文档；结构操作会同步迁移 cells / merges。
 */

export const GRID_VERSION = 1;
export const MAX_ROW_COUNT = 500;
export const MAX_COLUMN_COUNT = 50;
export const MAX_CELL_TEXT_LENGTH = 5000;
export const MAX_MERGE_COUNT = 2000;
export const DEFAULT_COLUMN_WIDTH = 140;
export const DEFAULT_ROW_COUNT = 6;
export const PLAN_GRID_YEARS = [2024, 2025, 2026, 2027, 2028];

export interface GridColumn {
  label: string;
  width: number;
}

export interface GridMerge {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface GridDoc {
  version: 1;
  columns: GridColumn[];
  rowCount: number;
  cells: Record<string, string>;
  merges: GridMerge[];
}

export interface GridSelection {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export interface GridCellPos {
  r: number;
  c: number;
}

export interface GridRenderCell extends GridCellPos {
  rowSpan: number;
  colSpan: number;
  text: string;
}

/** 默认列：沿用「04 ACG DFX事项排期」参考表的表头顺序与列语义。 */
export const DEFAULT_GRID_COLUMNS: GridColumn[] = [
  { label: '专项', width: 96 },
  { label: '目标', width: 180 },
  { label: '事项', width: 150 },
  { label: '具体事项', width: 280 },
  { label: '当前阶段', width: 110 },
  { label: '预计完成时间', width: 130 },
  { label: '进度说明', width: 280 },
  { label: '优先级', width: 90 },
  { label: '责任人', width: 120 },
  { label: '备注', width: 180 },
];

export function cellKey(r: number, c: number): string {
  return `${r}:${c}`;
}

export function parseCellKey(key: string): GridCellPos | null {
  const match = /^(\d+):(\d+)$/.exec(key);
  if (!match) return null;
  return { r: Number(match[1]), c: Number(match[2]) };
}

export function createDefaultGridDoc(): GridDoc {
  return {
    version: GRID_VERSION,
    columns: DEFAULT_GRID_COLUMNS.map((c) => ({ ...c })),
    rowCount: DEFAULT_ROW_COUNT,
    cells: {},
    merges: [],
  };
}

export function isInBounds(doc: GridDoc, r: number, c: number): boolean {
  return Number.isInteger(r) && Number.isInteger(c)
    && r >= 0 && r < doc.rowCount && c >= 0 && c < doc.columns.length;
}

export function normalizeSelection(selection: GridSelection): GridSelection {
  const r1 = Math.min(selection.r1, selection.r2);
  const r2 = Math.max(selection.r1, selection.r2);
  const c1 = Math.min(selection.c1, selection.c2);
  const c2 = Math.max(selection.c1, selection.c2);
  return { r1, c1, r2, c2 };
}

export function selectionArea(selection: GridSelection): number {
  const s = normalizeSelection(selection);
  return (s.r2 - s.r1 + 1) * (s.c2 - s.c1 + 1);
}

export function rectsIntersect(a: GridMerge, b: GridMerge): boolean {
  return a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
}

function sortMerges(merges: GridMerge[]): GridMerge[] {
  return merges
    .map((m) => ({ r1: m.r1, c1: m.c1, r2: m.r2, c2: m.c2 }))
    .sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1 || a.r2 - b.r2 || a.c2 - b.c2);
}

function normalizeMergeInput(value: unknown): GridMerge | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Partial<GridMerge>;
  const nums = [raw.r1, raw.c1, raw.r2, raw.c2];
  if (!nums.every((n) => Number.isInteger(n) && (n as number) >= 0)) return null;
  const r1 = Math.min(raw.r1 as number, raw.r2 as number);
  const r2 = Math.max(raw.r1 as number, raw.r2 as number);
  const c1 = Math.min(raw.c1 as number, raw.c2 as number);
  const c2 = Math.max(raw.c1 as number, raw.c2 as number);
  return { r1, c1, r2, c2 };
}

/** 找到覆盖 (r,c) 的合并区域（有则返回，无则 null）。 */
export function findMergeAt(doc: GridDoc, r: number, c: number): GridMerge | null {
  for (const merge of doc.merges) {
    if (r >= merge.r1 && r <= merge.r2 && c >= merge.c1 && c <= merge.c2) return merge;
  }
  return null;
}

/** 返回 (r,c) 所属的锚点（未合并时就是自身）。 */
export function resolveAnchor(doc: GridDoc, r: number, c: number): GridCellPos {
  const merge = findMergeAt(doc, r, c);
  return merge ? { r: merge.r1, c: merge.c1 } : { r, c };
}

export function getCellText(doc: GridDoc, r: number, c: number): string {
  if (!isInBounds(doc, r, c)) return '';
  const anchor = resolveAnchor(doc, r, c);
  return doc.cells[cellKey(anchor.r, anchor.c)] ?? '';
}

/** 编辑某个单元格（若在合并区域内则写入左上角锚点）。 */
export function setCellText(doc: GridDoc, r: number, c: number, value: string): GridDoc {
  if (!isInBounds(doc, r, c)) return doc;
  const anchor = resolveAnchor(doc, r, c);
  const key = cellKey(anchor.r, anchor.c);
  const nextText = String(value ?? '').slice(0, MAX_CELL_TEXT_LENGTH);
  const current = doc.cells[key] ?? '';
  if (current === nextText) return doc;
  const cells = { ...doc.cells };
  if (nextText === '') delete cells[key];
  else cells[key] = nextText;
  return { ...doc, cells };
}

/**
 * 合并选区：选区会先扩展覆盖所有相交的既有合并区域（反复闭包，直到不再相交），
 * 这样不会出现「部分压住旧合并块」的非法重叠；合并后只保留左上角内容。
 */
export function expandSelectionToMerges(doc: GridDoc, selection: GridSelection): GridSelection {
  let s = normalizeSelection(selection);
  let changed = true;
  while (changed) {
    changed = false;
    for (const merge of doc.merges) {
      if (!rectsIntersect(s, merge)) continue;
      const next = {
        r1: Math.min(s.r1, merge.r1),
        c1: Math.min(s.c1, merge.c1),
        r2: Math.max(s.r2, merge.r2),
        c2: Math.max(s.c2, merge.c2),
      };
      if (next.r1 !== s.r1 || next.c1 !== s.c1 || next.r2 !== s.r2 || next.c2 !== s.c2) {
        s = next;
        changed = true;
      }
    }
  }
  return s;
}

export function mergeSelection(doc: GridDoc, selection: GridSelection): GridDoc {
  const target = expandSelectionToMerges(doc, selection);
  if (!isInBounds(doc, target.r1, target.c1) || !isInBounds(doc, target.r2, target.c2)) return doc;
  if (selectionArea(target) < 2) return doc;

  const anchorText = getCellText(doc, target.r1, target.c1);
  const cells = { ...doc.cells };
  for (const key of Object.keys(cells)) {
    const pos = parseCellKey(key);
    if (!pos) continue;
    if (pos.r >= target.r1 && pos.r <= target.r2 && pos.c >= target.c1 && pos.c <= target.c2) {
      delete cells[key];
    }
  }
  if (anchorText) cells[cellKey(target.r1, target.c1)] = anchorText;

  const merges = doc.merges.filter((merge) => !rectsIntersect(merge, target));
  const newMerge = { r1: target.r1, c1: target.c1, r2: target.r2, c2: target.c2 };
  const alreadyExists = doc.merges.some(
    (merge) => merge.r1 === newMerge.r1 && merge.c1 === newMerge.c1
      && merge.r2 === newMerge.r2 && merge.c2 === newMerge.c2,
  );
  if (!alreadyExists && merges.length >= MAX_MERGE_COUNT) return doc;
  merges.push(newMerge);
  return { ...doc, cells, merges: sortMerges(merges) };
}

/** 拆分 (r,c) 所在的合并单元格：移除合并区域，内容留在左上角。 */
export function splitCell(doc: GridDoc, r: number, c: number): GridDoc {
  const merge = findMergeAt(doc, r, c);
  if (!merge) return doc;
  return { ...doc, merges: doc.merges.filter((m) => m !== merge) };
}

function shiftCellsRows(cells: Record<string, string>, at: number, count: number): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(cells)) {
    const pos = parseCellKey(key);
    if (!pos) continue;
    const r = pos.r >= at ? pos.r + count : pos.r;
    next[cellKey(r, pos.c)] = value;
  }
  return next;
}

function shiftCellsColumns(cells: Record<string, string>, at: number, count: number): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(cells)) {
    const pos = parseCellKey(key);
    if (!pos) continue;
    const c = pos.c >= at ? pos.c + count : pos.c;
    next[cellKey(pos.r, c)] = value;
  }
  return next;
}

/** 在 at 位置插入 count 行（0 表示最上方）；跨越插入点的合并区域会扩展。 */
export function insertRows(doc: GridDoc, at: number, count = 1): GridDoc {
  const n = Math.floor(Number(count));
  if (!Number.isInteger(n) || n < 1) return doc;
  if (!Number.isInteger(at) || at < 0 || at > doc.rowCount) return doc;
  if (doc.rowCount + n > MAX_ROW_COUNT) return doc;

  const cells = shiftCellsRows(doc.cells, at, n);
  const merges = doc.merges.map((m) => {
    if (at <= m.r1) return { ...m, r1: m.r1 + n, r2: m.r2 + n };
    if (at <= m.r2) return { ...m, r2: m.r2 + n };
    return { ...m };
  });
  return { ...doc, rowCount: doc.rowCount + n, cells, merges: sortMerges(merges) };
}

/** 在 at 位置插入 count 列；跨越插入点的合并区域会扩展。 */
export function insertColumns(doc: GridDoc, at: number, count = 1): GridDoc {
  const n = Math.floor(Number(count));
  if (!Number.isInteger(n) || n < 1) return doc;
  if (!Number.isInteger(at) || at < 0 || at > doc.columns.length) return doc;
  if (doc.columns.length + n > MAX_COLUMN_COUNT) return doc;

  const labels = new Set(doc.columns.map((col) => col.label));
  const added: GridColumn[] = [];
  for (let i = 0; i < n; i++) {
    let index = doc.columns.length + i + 1;
    let label = `新列${index}`;
    while (labels.has(label)) {
      index += 1;
      label = `新列${index}`;
    }
    labels.add(label);
    added.push({ label, width: DEFAULT_COLUMN_WIDTH });
  }
  const columns = [...doc.columns.slice(0, at), ...added, ...doc.columns.slice(at)];
  const cells = shiftCellsColumns(doc.cells, at, n);
  const merges = doc.merges.map((m) => {
    if (at <= m.c1) return { ...m, c1: m.c1 + n, c2: m.c2 + n };
    if (at <= m.c2) return { ...m, c2: m.c2 + n };
    return { ...m };
  });
  return { ...doc, columns, cells, merges: sortMerges(merges) };
}

/**
 * 删除 at 行：
 *  - 合并区域整体下移/上移；包含被删行的合并区域缩小；
 *  - 若被删行是合并区域的首行，左上角内容会转移到新的首行；
 *  - 合并区域缩成单格时移除该合并；只剩一行时禁止删除（返回原文档）。
 */
export function deleteRow(doc: GridDoc, at: number): GridDoc {
  if (!Number.isInteger(at) || at < 0 || at >= doc.rowCount || doc.rowCount <= 1) return doc;

  const cells: Record<string, string> = {};
  for (const [key, value] of Object.entries(doc.cells)) {
    const pos = parseCellKey(key);
    if (!pos || pos.r === at) continue;
    const r = pos.r > at ? pos.r - 1 : pos.r;
    cells[cellKey(r, pos.c)] = value;
  }

  const merges: GridMerge[] = [];
  for (const merge of doc.merges) {
    if (at < merge.r1) {
      merges.push({ ...merge, r1: merge.r1 - 1, r2: merge.r2 - 1 });
      continue;
    }
    if (at > merge.r2) {
      merges.push({ ...merge });
      continue;
    }
    const anchorText = doc.cells[cellKey(merge.r1, merge.c1)] ?? '';
    const newR2 = merge.r2 - 1;
    if (newR2 < merge.r1) continue;
    if (at === merge.r1 && anchorText) cells[cellKey(merge.r1, merge.c1)] = anchorText;
    const keptRowSpan = newR2 - merge.r1 + 1;
    const keptColSpan = merge.c2 - merge.c1 + 1;
    if (keptRowSpan * keptColSpan > 1) {
      merges.push({ r1: merge.r1, c1: merge.c1, r2: newR2, c2: merge.c2 });
    }
  }
  return { ...doc, rowCount: doc.rowCount - 1, cells, merges: sortMerges(merges) };
}

/** 删除 at 列，合并区域与左上角内容的处理规则同 deleteRow。 */
export function deleteColumn(doc: GridDoc, at: number): GridDoc {
  if (!Number.isInteger(at) || at < 0 || at >= doc.columns.length || doc.columns.length <= 1) return doc;

  const cells: Record<string, string> = {};
  for (const [key, value] of Object.entries(doc.cells)) {
    const pos = parseCellKey(key);
    if (!pos || pos.c === at) continue;
    const c = pos.c > at ? pos.c - 1 : pos.c;
    cells[cellKey(pos.r, c)] = value;
  }

  const merges: GridMerge[] = [];
  for (const merge of doc.merges) {
    if (at < merge.c1) {
      merges.push({ ...merge, c1: merge.c1 - 1, c2: merge.c2 - 1 });
      continue;
    }
    if (at > merge.c2) {
      merges.push({ ...merge });
      continue;
    }
    const anchorText = doc.cells[cellKey(merge.r1, merge.c1)] ?? '';
    const newC2 = merge.c2 - 1;
    if (newC2 < merge.c1) continue;
    if (at === merge.c1 && anchorText) cells[cellKey(merge.r1, merge.c1)] = anchorText;
    const keptColSpan = newC2 - merge.c1 + 1;
    const keptRowSpan = merge.r2 - merge.r1 + 1;
    if (keptRowSpan * keptColSpan > 1) {
      merges.push({ r1: merge.r1, c1: merge.c1, r2: merge.r2, c2: newC2 });
    }
  }
  const columns = doc.columns.filter((_, index) => index !== at);
  return { ...doc, columns, cells, merges: sortMerges(merges) };
}

/** 渲染用单元格列表：跳过被合并覆盖的非锚点单元格，返回锚点及其 rowSpan/colSpan。 */
export function renderCells(doc: GridDoc): GridRenderCell[] {
  const anchors = new Map<string, GridMerge>();
  const covered = new Set<string>();
  for (const merge of doc.merges) {
    anchors.set(cellKey(merge.r1, merge.c1), merge);
    for (let r = merge.r1; r <= merge.r2; r++) {
      for (let c = merge.c1; c <= merge.c2; c++) {
        if (r === merge.r1 && c === merge.c1) continue;
        covered.add(cellKey(r, c));
      }
    }
  }
  const list: GridRenderCell[] = [];
  for (let r = 0; r < doc.rowCount; r++) {
    for (let c = 0; c < doc.columns.length; c++) {
      const key = cellKey(r, c);
      if (covered.has(key)) continue;
      const merge = anchors.get(key);
      list.push({
        r,
        c,
        text: doc.cells[key] ?? '',
        rowSpan: merge ? merge.r2 - merge.r1 + 1 : 1,
        colSpan: merge ? merge.c2 - merge.c1 + 1 : 1,
      });
    }
  }
  return list;
}

export function renderCellsByRow(doc: GridDoc): GridRenderCell[][] {
  const rows: GridRenderCell[][] = Array.from({ length: doc.rowCount }, () => []);
  for (const cell of renderCells(doc)) rows[cell.r].push(cell);
  return rows;
}

/** 规范化任意输入（用于加载旧数据/外部数据），丢弃越界或非法项，保证不变量。 */
export function normalizeGridDoc(raw: unknown): GridDoc {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return createDefaultGridDoc();
  const input = raw as Partial<GridDoc>;

  let columns: GridColumn[] = [];
  const rawColumns: unknown = input.columns;
  if (Array.isArray(rawColumns)) {
    columns = rawColumns.slice(0, MAX_COLUMN_COUNT).map((col, index) => {
      if (typeof col === 'string') return { label: col.trim() || `列${index + 1}`, width: DEFAULT_COLUMN_WIDTH };
      const item = (col && typeof col === 'object' ? col : {}) as Partial<GridColumn>;
      const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim().slice(0, 60) : `列${index + 1}`;
      const widthNum = Number(item.width);
      const width = Number.isFinite(widthNum) ? Math.min(800, Math.max(40, Math.round(widthNum))) : DEFAULT_COLUMN_WIDTH;
      return { label, width };
    });
  }
  if (!columns.length) columns = DEFAULT_GRID_COLUMNS.map((col) => ({ ...col }));

  let rowCount = Number(input.rowCount);
  if (!Number.isInteger(rowCount) || rowCount < 1) rowCount = DEFAULT_ROW_COUNT;
  rowCount = Math.min(rowCount, MAX_ROW_COUNT);

  const cells: Record<string, string> = {};
  if (input.cells && typeof input.cells === 'object' && !Array.isArray(input.cells)) {
    for (const [key, value] of Object.entries(input.cells)) {
      const pos = parseCellKey(key);
      if (!pos || pos.r >= rowCount || pos.c >= columns.length) continue;
      if (typeof value !== 'string' || value === '') continue;
      cells[cellKey(pos.r, pos.c)] = value.slice(0, MAX_CELL_TEXT_LENGTH);
    }
  }

  const merges: GridMerge[] = [];
  if (Array.isArray(input.merges)) {
    for (const candidate of input.merges.slice(0, MAX_MERGE_COUNT)) {
      const merge = normalizeMergeInput(candidate);
      if (!merge) continue;
      if (merge.r1 === merge.r2 && merge.c1 === merge.c2) continue;
      if (merge.r2 >= rowCount || merge.c2 >= columns.length) continue;
      if (merges.some((existing) => rectsIntersect(existing, merge))) continue;
      merges.push(merge);
    }
  }

  for (const merge of merges) {
    for (let r = merge.r1; r <= merge.r2; r++) {
      for (let c = merge.c1; c <= merge.c2; c++) {
        if (r === merge.r1 && c === merge.c1) continue;
        delete cells[cellKey(r, c)];
      }
    }
  }

  return {
    version: GRID_VERSION,
    columns,
    rowCount,
    cells,
    merges: sortMerges(merges),
  };
}
