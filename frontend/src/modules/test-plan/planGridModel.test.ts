import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GRID_COLUMNS,
  MAX_MERGE_COUNT,
  MAX_ROW_COUNT,
  cellKey,
  createDefaultGridDoc,
  deleteColumn,
  deleteRow,
  expandSelectionToMerges,
  getCellText,
  insertColumns,
  insertRows,
  isInBounds,
  mergeSelection,
  normalizeGridDoc,
  renderCells,
  renderCellsByRow,
  setCellText,
  splitCell,
  type GridDoc,
} from './planGridModel';

function makeDoc(rowCount = 4, columnCount = 4): GridDoc {
  return {
    version: 1,
    columns: Array.from({ length: columnCount }, (_, i) => ({ label: `列${i + 1}`, width: 120 })),
    rowCount,
    cells: {},
    merges: [],
  };
}

describe('planGridModel · 默认文档与基础编辑', () => {
  it('默认文档沿用参考表头（专项/目标/事项/具体事项/…）且带合理宽度', () => {
    const doc = createDefaultGridDoc();
    expect(doc.version).toBe(1);
    expect(doc.columns.map((col) => col.label)).toEqual([
      '专项', '目标', '事项', '具体事项', '当前阶段', '预计完成时间', '进度说明', '优先级', '责任人', '备注',
    ]);
    expect(doc.columns.every((col) => col.width > 0)).toBe(true);
    expect(doc.rowCount).toBeGreaterThanOrEqual(1);
    expect(doc.merges).toEqual([]);
    expect(doc.cells).toEqual({});
    expect(doc.columns).not.toBe(DEFAULT_GRID_COLUMNS);
  });

  it('setCellText：写值/清空/越界保护；同一值不做无意义拷贝', () => {
    const doc = makeDoc();
    const next = setCellText(doc, 0, 1, '方案设计');
    expect(next.cells[cellKey(0, 1)]).toBe('方案设计');
    expect(doc.cells[cellKey(0, 1)]).toBeUndefined();
    expect(setCellText(next, 0, 1, '方案设计')).toBe(next);
    expect(setCellText(next, 0, 1, '').cells[cellKey(0, 1)]).toBeUndefined();
    expect(setCellText(doc, 99, 0, 'x')).toBe(doc);
    expect(setCellText(doc, 0, 99, 'x')).toBe(doc);
    expect(setCellText(doc, -1, 0, 'x')).toBe(doc);
    expect(getCellText(next, 0, 1)).toBe('方案设计');
    expect(getCellText(next, 9, 9)).toBe('');
  });

  it('isInBounds 检查浮点/负数/边界', () => {
    const doc = makeDoc(2, 2);
    expect(isInBounds(doc, 0, 0)).toBe(true);
    expect(isInBounds(doc, 1, 1)).toBe(true);
    expect(isInBounds(doc, 2, 1)).toBe(false);
    expect(isInBounds(doc, 1, 2)).toBe(false);
    expect(isInBounds(doc, 0.5, 0)).toBe(false);
    expect(isInBounds(doc, -1, 0)).toBe(false);
  });
});

describe('planGridModel · 合并单元格与边界', () => {
  it('合并 2×2 区域：保留左上角内容，其余内容丢弃，只记录一个矩形', () => {
    let doc = makeDoc();
    doc = setCellText(doc, 0, 0, 'A');
    doc = setCellText(doc, 0, 1, 'B');
    doc = setCellText(doc, 1, 0, 'C');
    doc = setCellText(doc, 1, 1, 'D');
    const merged = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    expect(merged.merges).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 1 }]);
    expect(merged.cells).toEqual({ [cellKey(0, 0)]: 'A' });
    // 被覆盖单元格读取到锚点内容
    expect(getCellText(merged, 1, 1)).toBe('A');
  });

  it('单格选区/越界选区不产生合并；合并后再次合并相同区域保持稳定', () => {
    const doc = makeDoc();
    expect(mergeSelection(doc, { r1: 1, c1: 1, r2: 1, c2: 1 })).toBe(doc);
    expect(mergeSelection(doc, { r1: 0, c1: 0, r2: 9, c2: 9 })).toBe(doc);
    expect(mergeSelection(doc, { r1: -1, c1: 0, r2: 1, c2: 1 })).toBe(doc);
    const merged = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    const again = mergeSelection(merged, { r1: 0, c1: 0, r2: 1, c2: 1 });
    expect(again.merges).toEqual(merged.merges);
  });

  it('选区部分压住既有合并区域时，先扩展选区再合并，不产生重叠合并', () => {
    let doc = makeDoc(5, 5);
    doc = setCellText(doc, 0, 0, 'A');
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    // 选区从 B2（被合并覆盖）扩到 C3：扩展后应覆盖 A1:C3
    const expanded = expandSelectionToMerges(doc, { r1: 1, c1: 1, r2: 2, c2: 2 });
    expect(expanded).toEqual({ r1: 0, c1: 0, r2: 2, c2: 2 });
    const merged = mergeSelection(doc, { r1: 1, c1: 1, r2: 2, c2: 2 });
    expect(merged.merges).toEqual([{ r1: 0, c1: 0, r2: 2, c2: 2 }]);
    expect(merged.cells[cellKey(0, 0)]).toBe('A');
  });

  it('嵌套/连续相交的多个合并块：扩展闭包直到覆盖全部相交块', () => {
    let doc = makeDoc(6, 6);
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 2 }); // A1:C2
    doc = mergeSelection(doc, { r1: 2, c1: 2, r2: 4, c2: 3 }); // C3:D5，与上一个在 C2? 不相交（行 2 开始）
    // 选区 B2:D4 同时压到两个块，扩展后应为 A1:D5
    const expanded = expandSelectionToMerges(doc, { r1: 1, c1: 1, r2: 3, c2: 3 });
    expect(expanded).toEqual({ r1: 0, c1: 0, r2: 4, c2: 3 });
    const merged = mergeSelection(doc, { r1: 1, c1: 1, r2: 3, c2: 3 });
    expect(merged.merges).toEqual([{ r1: 0, c1: 0, r2: 4, c2: 3 }]);
  });

  it('合并区域跨越整行/整列（选择部分行/列）正常工作', () => {
    const horizontal = makeDoc(3, 3);
    const h = mergeSelection(horizontal, { r1: 1, c1: 0, r2: 1, c2: 2 });
    expect(h.merges).toEqual([{ r1: 1, c1: 0, r2: 1, c2: 2 }]);
    const vertical = makeDoc(3, 3);
    const v = mergeSelection(vertical, { r1: 0, c1: 2, r2: 2, c2: 2 });
    expect(v.merges).toEqual([{ r1: 0, c1: 2, r2: 2, c2: 2 }]);
  });

  it('拆分合并区域：移除合并只保留左上角内容，未合并单元格拆分是空操作', () => {
    let doc = makeDoc();
    doc = setCellText(doc, 0, 0, 'A');
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    const split = splitCell(doc, 1, 1);
    expect(split.merges).toEqual([]);
    expect(split.cells[cellKey(0, 0)]).toBe('A');
    expect(getCellText(split, 1, 1)).toBe('');
    expect(splitCell(split, 0, 0)).toBe(split);
  });

  it('setCellText 对合并区域内非锚点单元格写入锚点', () => {
    let doc = makeDoc();
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    const next = setCellText(doc, 1, 1, '编辑');
    expect(next.cells).toEqual({ [cellKey(0, 0)]: '编辑' });
    expect(getCellText(next, 0, 0)).toBe('编辑');
  });
});

describe('planGridModel · 插入/删除行与合并迁移', () => {
  it('在合并区域上方插入行：合并整体下移，单元格与内容一起下移', () => {
    let doc = makeDoc();
    doc = setCellText(doc, 0, 0, 'anchor');
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    const next = insertRows(doc, 0, 1);
    expect(next.rowCount).toBe(5);
    expect(next.merges).toEqual([{ r1: 1, c1: 0, r2: 2, c2: 1 }]);
    expect(next.cells[cellKey(1, 0)]).toBe('anchor');
    expect(next.cells[cellKey(0, 0)]).toBeUndefined();
  });

  it('在合并区域内部插入行：合并向下扩展', () => {
    let doc = makeDoc();
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 2, c2: 1 });
    const next = insertRows(doc, 1, 1);
    expect(next.merges).toEqual([{ r1: 0, c1: 0, r2: 3, c2: 1 }]);
    const inside = insertRows(doc, 2, 1);
    expect(inside.merges).toEqual([{ r1: 0, c1: 0, r2: 3, c2: 1 }]);
  });

  it('在合并区域下方/结尾插入行：合并不受影响', () => {
    let doc = makeDoc();
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    const below = insertRows(doc, 2, 1);
    expect(below.merges).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 1 }]);
    const end = insertRows(doc, doc.rowCount, 1);
    expect(end.merges).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 1 }]);
  });

  it('在合并区域左侧插入列：合并整体右移；右侧不影响', () => {
    let doc = makeDoc();
    doc = setCellText(doc, 0, 1, 'B');
    doc = mergeSelection(doc, { r1: 0, c1: 1, r2: 1, c2: 2 });
    const left = insertColumns(doc, 0, 1);
    expect(left.columns).toHaveLength(5);
    expect(left.merges).toEqual([{ r1: 0, c1: 2, r2: 1, c2: 3 }]);
    expect(left.cells[cellKey(0, 2)]).toBe('B');
    const right = insertColumns(doc, 3, 1);
    expect(right.merges).toEqual([{ r1: 0, c1: 1, r2: 1, c2: 2 }]);
    expect(right.columns.map((col) => col.label).slice(0, 3)).toEqual(['列1', '列2', '列3']);
  });

  it('插入列：内部列扩展合并区域，新列名称唯一', () => {
    let doc = makeDoc();
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 0, c2: 1 });
    const inside = insertColumns(doc, 1, 1);
    expect(inside.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 2 }]);
    const labels = inside.columns.map((col) => col.label);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('删除合并区域上方/下方/中间行：合并位置与尺寸正确', () => {
    let doc = makeDoc(6, 4);
    doc = setCellText(doc, 2, 1, 'X');
    doc = mergeSelection(doc, { r1: 2, c1: 1, r2: 4, c2: 2 }); // 3 行高
    // 上方删除
    const above = deleteRow(doc, 0);
    expect(above.merges).toEqual([{ r1: 1, c1: 1, r2: 3, c2: 2 }]);
    expect(above.cells[cellKey(1, 1)]).toBe('X');
    // 下方删除
    const below = deleteRow(doc, 5);
    expect(below.merges).toEqual([{ r1: 2, c1: 1, r2: 4, c2: 2 }]);
    // 中间行删除
    const middle = deleteRow(doc, 3);
    expect(middle.merges).toEqual([{ r1: 2, c1: 1, r2: 3, c2: 2 }]);
    expect(middle.cells[cellKey(2, 1)]).toBe('X');
    expect(middle.rowCount).toBe(5);
  });

  it('删除合并区域的首行：高度减一并保留锚点内容到新的首行', () => {
    let doc = makeDoc(5, 4);
    doc = setCellText(doc, 1, 1, 'anchor');
    doc = mergeSelection(doc, { r1: 1, c1: 1, r2: 3, c2: 2 });
    const next = deleteRow(doc, 1);
    expect(next.merges).toEqual([{ r1: 1, c1: 1, r2: 2, c2: 2 }]);
    expect(next.cells[cellKey(1, 1)]).toBe('anchor');
    expect(getCellText(next, 2, 2)).toBe('anchor');
  });

  it('删除两行高合并区域中的任一行：保留剩余一行的横向合并；内容仍保留', () => {
    let doc = makeDoc(4, 4);
    doc = setCellText(doc, 0, 0, 'A');
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 1 });
    const delTop = deleteRow(doc, 0);
    expect(delTop.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 1 }]);
    expect(delTop.cells[cellKey(0, 0)]).toBe('A');
    const delBottom = deleteRow(doc, 1);
    expect(delBottom.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 1 }]);
    expect(delBottom.cells[cellKey(0, 0)]).toBe('A');
  });

  it('删除两行两列合并区域的一列：保留纵向合并；内容仍保留', () => {
    let doc = makeDoc(4, 4);
    doc = setCellText(doc, 0, 1, 'A');
    doc = mergeSelection(doc, { r1: 0, c1: 1, r2: 1, c2: 2 });
    const delLeft = deleteColumn(doc, 1);
    expect(delLeft.merges).toEqual([{ r1: 0, c1: 1, r2: 1, c2: 1 }]);
    expect(delLeft.cells[cellKey(0, 1)]).toBe('A');
    const delRight = deleteColumn(doc, 2);
    expect(delRight.merges).toEqual([{ r1: 0, c1: 1, r2: 1, c2: 1 }]);
    expect(delRight.cells[cellKey(0, 1)]).toBe('A');
  });

  it('删除单行高合并区域所在行：该区域与内容一起删除', () => {
    let doc = makeDoc(3, 3);
    doc = setCellText(doc, 1, 0, 'A');
    doc = mergeSelection(doc, { r1: 1, c1: 0, r2: 1, c2: 2 });
    const next = deleteRow(doc, 1);
    expect(next.merges).toEqual([]);
    expect(next.cells).toEqual({});
    expect(next.rowCount).toBe(2);
  });

  it('只余一行/一列时禁止删除（返回原文档）；越界/非法索引也不改变文档', () => {
    const doc = makeDoc(1, 1);
    expect(deleteRow(doc, 0)).toBe(doc);
    expect(deleteColumn(doc, 0)).toBe(doc);
    const d2 = makeDoc(2, 2);
    expect(deleteRow(d2, -1)).toBe(d2);
    expect(deleteRow(d2, 2)).toBe(d2);
    expect(deleteColumn(d2, 99)).toBe(d2);
    expect(insertRows(d2, 3, 1)).toBe(d2);
    expect(insertRows(d2, 0, 0)).toBe(d2);
    expect(insertColumns(d2, 3, 1)).toBe(d2);
  });

  it('删除列：合并区域位于左/右/内部时的迁移与内容保留', () => {
    let doc = makeDoc(4, 5);
    doc = setCellText(doc, 1, 1, 'X');
    doc = mergeSelection(doc, { r1: 1, c1: 1, r2: 2, c2: 3 }); // 3 列宽
    const before = deleteColumn(doc, 0);
    expect(before.merges).toEqual([{ r1: 1, c1: 0, r2: 2, c2: 2 }]);
    expect(before.cells[cellKey(1, 0)]).toBe('X');
    expect(before.columns).toHaveLength(4);
    const after = deleteColumn(doc, 4);
    expect(after.merges).toEqual([{ r1: 1, c1: 1, r2: 2, c2: 3 }]);
    const inner = deleteColumn(doc, 1);
    expect(inner.merges).toEqual([{ r1: 1, c1: 1, r2: 2, c2: 2 }]);
    expect(inner.cells[cellKey(1, 1)]).toBe('X');
    const mid = deleteColumn(doc, 2);
    expect(mid.merges).toEqual([{ r1: 1, c1: 1, r2: 2, c2: 2 }]);
    expect(mid.cells[cellKey(1, 1)]).toBe('X');
  });

  it('删除两列宽合并区域的任意一列：合并塌缩移除，内容保留', () => {
    let doc = makeDoc(3, 4);
    doc = setCellText(doc, 0, 1, 'A');
    doc = mergeSelection(doc, { r1: 0, c1: 1, r2: 0, c2: 2 });
    const left = deleteColumn(doc, 1);
    expect(left.merges).toEqual([]);
    expect(left.cells[cellKey(0, 1)]).toBe('A');
    const right = deleteColumn(doc, 2);
    expect(right.merges).toEqual([]);
    expect(right.cells[cellKey(0, 1)]).toBe('A');
  });

  it('行/列插入超过上限时拒绝操作', () => {
    const doc = makeDoc(MAX_ROW_COUNT, 2);
    expect(insertRows(doc, 0, 1)).toBe(doc);
    const wide = makeDoc(2, 50);
    expect(insertColumns(wide, 0, 1)).toBe(wide);
    expect(insertColumns(wide, 50, 1)).toBe(wide);
  });

  it('合并数量达到 MAX_MERGE_COUNT 后 mergeSelection 不再新增合并', () => {
    let doc = makeDoc(200, 50);
    for (let i = 0; i < MAX_MERGE_COUNT; i++) {
      const row = Math.floor(i / 25);
      const col = (i % 25) * 2;
      doc = mergeSelection(doc, { r1: row, c1: col, r2: row, c2: col + 1 });
    }
    expect(doc.merges).toHaveLength(MAX_MERGE_COUNT);
    const blocked = mergeSelection(doc, { r1: 150, c1: 0, r2: 150, c2: 1 });
    expect(blocked).toBe(doc);
  });
});

describe('planGridModel · 渲染与规范化', () => {
  it('renderCells/renderCellsByRow 跳过被覆盖单元格并返回 rowSpan/colSpan', () => {
    let doc = makeDoc(3, 4);
    doc = mergeSelection(doc, { r1: 0, c1: 0, r2: 1, c2: 2 }); // 2x3
    const cells = renderCells(doc);
    expect(cells.map((c) => `${c.r}:${c.c}`)).toEqual([
      '0:0', '0:3', '1:3', '2:0', '2:1', '2:2', '2:3',
    ]);
    const anchor = cells.find((c) => c.r === 0 && c.c === 0)!;
    expect(anchor.rowSpan).toBe(2);
    expect(anchor.colSpan).toBe(3);
    const byRow = renderCellsByRow(doc);
    expect(byRow).toHaveLength(3);
    expect(byRow[0].map((c) => c.c)).toEqual([0, 3]);
    expect(byRow[1].map((c) => c.c)).toEqual([3]);
    expect(byRow[2].map((c) => c.c)).toEqual([0, 1, 2, 3]);
  });

  it('normalizeGridDoc：非法输入回退默认文档；合法文档去重/清理覆盖单元格/丢弃越界与重叠合并', () => {
    expect(normalizeGridDoc(null)).toEqual(createDefaultGridDoc());
    expect(normalizeGridDoc('bad')).toEqual(createDefaultGridDoc());
    const raw = {
      version: 1,
      columns: [{ label: ' A ', width: 100 }, 'B'],
      rowCount: 3,
      cells: {
        '0:0': 'keep',
        '1:1': 'covered',
        '9:9': 'out',
        bad: 'x',
      },
      merges: [
        { r1: 0, c1: 0, r2: 1, c2: 1 },
        { r1: 1, c1: 1, r2: 2, c2: 1 }, // 与上一个重叠 → 丢弃
        { r1: 2, c1: 2, r2: 2, c2: 2 }, // 单格 → 丢弃
        { r1: 0, c1: 3, r2: 0, c2: 4 }, // 越界 → 丢弃
      ],
    };
    const doc = normalizeGridDoc(raw);
    expect(doc.columns).toEqual([{ label: 'A', width: 100 }, { label: 'B', width: 140 }]);
    expect(doc.rowCount).toBe(3);
    expect(doc.cells).toEqual({ '0:0': 'keep' });
    expect(doc.merges).toEqual([{ r1: 0, c1: 0, r2: 1, c2: 1 }]);
    expect(doc.version).toBe(1);
  });

  it('normalizeGridDoc 接受不带 columns/rowCount 的旧数据并回到安全默认值', () => {
    const doc = normalizeGridDoc({ merges: [{ r1: 0, c1: 0, r2: 0, c2: 1 }] });
    expect(doc.columns.length).toBe(DEFAULT_GRID_COLUMNS.length);
    expect(doc.rowCount).toBe(6);
    expect(doc.cells).toEqual({});
    expect(doc.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 1 }]);
  });

  it('单元格文本超过 5000 字符截断：setCellText 与 normalizeGridDoc 都不超限', () => {
    const long = '字'.repeat(6000);
    const doc = setCellText(makeDoc(), 0, 0, long);
    expect(doc.cells[cellKey(0, 0)].length).toBe(5000);
    const normalized = normalizeGridDoc({ columns: [{ label: 'A', width: 100 }], rowCount: 2, cells: { '0:0': long } });
    expect(normalized.cells['0:0'].length).toBe(5000);
  });

  it('合并数量最多 2000：normalizeGridDoc 丢弃第 2001 个及之后的合并', () => {
    const columns = Array.from({ length: 50 }, (_, i) => ({ label: `列${i + 1}`, width: 120 }));
    const merges: { r1: number; c1: number; r2: number; c2: number }[] = [];
    outer: for (let r = 0; r < 500; r++) {
      for (let c = 0; c < 50; c += 2) {
        merges.push({ r1: r, c1: c, r2: r, c2: c + 1 });
        if (merges.length === 2001) break outer;
      }
    }
    const doc = normalizeGridDoc({ columns, rowCount: 500, cells: {}, merges });
    expect(doc.merges).toHaveLength(2000);
    expect(doc.merges[1999]).toEqual({ r1: 79, c1: 48, r2: 79, c2: 49 });
  });
});
