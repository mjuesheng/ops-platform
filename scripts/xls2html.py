#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""真实 .xls/.xlsx -> dfx-ops-console 测试计划透视表 HTML 转换器

把用户上传的真实二进制 Excel(模板数据) 转换为平台前端 tpParsePivotXls 所期望的
HTML 表格格式(与「下载模板」的 HTML 伪 xls 结构一致), 从而复用现有前端解析逻辑。

支持:
  - .xls   : xlrd(BIFF 老格式)
  - .xlsx  : openpyxl

用法:
  python3 xls2html.py <input.xls|xlsx>  ->  stdout 打印 JSON {"html": "...", "months": [...]}

表格结构约定(与模板一致):
  thead row1: 固定四列(版本/类型/特性/总体策略) rowspan=2 + 每月 month colspan
  thead row2: 月计划 + 第N周
  tbody    : 数据行(版本|类型|特性|总体策略 + 各月各周单元格)
说明横幅行(模板说明)与额外的日期标签行会被自动折叠/忽略。
"""
import json
import re
import sys

FIXED = ['版本', '类型', '特性', '总体策略']
FIXED_N = len(FIXED)


def esc(s):
    s = str(s)
    return (s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
             .replace('"', '&quot;').replace('\n', '<br/>').replace('\r', ''))


def load_rows(path):
    lower = path.lower()
    if lower.endswith('.xlsx'):
        import openpyxl
        wb = openpyxl.load_workbook(path, data_only=True, read_only=False)
        name = '导入模板' if '导入模板' in wb.sheetnames else wb.sheetnames[0]
        ws = wb[name]
        raw = [[('' if ws.cell(row=r + 1, column=c + 1).value is None else str(ws.cell(row=r + 1, column=c + 1).value))
                for c in range(ws.max_column)] for r in range(ws.max_row)]
        expanded = [raw[r][:] for r in range(len(raw))]
        for rng in ws.merged_cells.ranges:
            anchor = expanded[rng.min_row - 1][rng.min_col - 1]
            for r in range(rng.min_row - 1, rng.max_row):
                for c in range(rng.min_col - 1, rng.max_col):
                    expanded[r][c] = anchor
        return raw, expanded
    # .xls (老二进制 BIFF)
    import xlrd
    wb = xlrd.open_workbook(path, formatting_info=True)
    name = '导入模板' if '导入模板' in wb.sheet_names() else wb.sheet_by_index(0).name
    sh = wb.sheet_by_name(name)

    def f(v):
        if isinstance(v, float) and v == int(v):
            return str(int(v))
        return '' if v is None else str(v)

    raw = [[f(sh.cell_value(r, c)) for c in range(sh.ncols)] for r in range(sh.nrows)]
    expanded = [raw[r][:] for r in range(len(raw))]
    # 展开合并单元格: 合并区(含纵横)的每个格子取左上角的值
    for (rl, rh, cl, ch) in sh.merged_cells:
        if rh <= rl or ch <= cl:
            continue
        anchor = expanded[rl][cl]
        for r in range(rl, rh):
            for c in range(cl, ch):
                expanded[r][c] = anchor
    return raw, expanded


def convert(path):
    raw_rows, rows = load_rows(path)
    # 定位固定表头行: 用未展开行(避免纵向合并展开把值填进表头), 第0列和第1列分别为"版本/类型"
    header_row = -1
    for r in range(len(raw_rows)):
        if raw_rows[r][0].strip() in FIXED and raw_rows[r][1].strip() in FIXED:
            header_row = r
            break
    if header_row < 0:
        return {'error': '未找到"版本/类型"表头，请使用「下载模板」的模板格式'}
    hr = raw_rows[header_row]

    # 月份位置: 用未展开的原始表头行检测 "N月"(仅在合并起始列出现), 避免横向合并展开后每列都命中
    mpos = []
    for c in range(FIXED_N, len(hr)):
        m = re.findall(r'(\d+)月', hr[c].strip())
        if m:
            mpos.append((c, int(m[0])))
    if not mpos:
        return {'error': '未找到月份列，请使用「下载模板」的模板格式'}

    # 月跨度边界: 首月从固定列尾开始, 之后每遇到一个后续 "N月" 列开启新月份
    # (第 1 个 mpos 就是首个月的月份单元格, 不额外开一列)
    boundaries = [FIXED_N] + [c for (c, _) in mpos][1:]
    spans = []
    for i in range(len(boundaries)):
        start = boundaries[i]
        end = boundaries[i + 1] if i + 1 < len(boundaries) else len(hr)
        month = mpos[i][1]
        spans.append({'month': month, 'start': start, 'end': end})

    # 子表头行(表头下一行)的周标签
    sub = raw_rows[header_row + 1] if header_row + 1 < len(raw_rows) else []

    # 数据起始行: 之后第一行 版本/类型/特性 均非空 且非固定表头
    data_start = header_row + 1
    while data_start < len(rows):
        c0 = rows[data_start][0].strip()
        c1 = rows[data_start][1].strip()
        c2 = rows[data_start][2].strip()
        if c0 and c1 and c2 and c0 not in FIXED and c1 not in FIXED:
            break
        data_start += 1

    parts = ['<html><body>',
             '<table border="1" cellspacing="0" cellpadding="0" style="border-collapse:collapse">']
    parts.append('<thead><tr>')
    for h in FIXED:
        parts.append('<th rowspan="2">%s</th>' % esc(h))
    for sp in spans:
        parts.append('<th colspan="%d">%d月</th>' % (sp['end'] - sp['start'], sp['month']))
    parts.append('</tr><tr>')
    for sp in spans:
        for c in range(sp['start'], sp['end']):
            lbl = sub[c].strip() if c < len(sub) else ''
            parts.append('<th>%s</th>' % esc(lbl))
    parts.append('</tr></thead><tbody>')

    last_col = FIXED_N + sum(sp['end'] - sp['start'] for sp in spans)
    # 向下继承补全固定三列: 若某行 版本/类型/特性 为空, 沿用上一非空行的值(兼容未合并的重复行)
    carry = ['', '', '', '']
    for r in range(data_start, len(rows)):
        cells = rows[r]
        if not any(cells[c].strip() for c in range(min(len(cells), last_col))):
            continue
        row4 = []
        for i in range(FIXED_N):
            v = cells[i].strip() if i < len(cells) else ''
            if v:
                carry[i] = v
            row4.append(carry[i])
        parts.append('<tr>')
        for i in range(FIXED_N):
            parts.append('<td>%s</td>' % esc(row4[i]))
        for sp in spans:
            for c in range(sp['start'], sp['end']):
                v = cells[c].strip() if c < len(cells) else ''
                cls = 'month-plan-cell' if c == sp['start'] else ''
                parts.append('<td class="%s">%s</td>' % (cls, esc(v)))
        parts.append('</tr>')
    parts.append('</tbody></table></body></html>')
    return {'html': ''.join(parts), 'months': [sp['month'] for sp in spans]}


if __name__ == '__main__':
    if len(sys.argv) < 2:
        sys.stderr.write('usage: xls2html.py <input.xls|xlsx>\n')
        sys.exit(2)
    try:
        result = convert(sys.argv[1])
    except Exception as exc:  # noqa: BLE001
        result = {'error': 'Excel 解析失败: %s' % (exc,)}
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
