#!/usr/bin/env python3
"""
周报生成脚本
从 stdin 读取 JSON 数据，基于模版 docx 生成周报。

输入格式（stdin JSON）：
{
  "template_path": "/path/to/周报模版.docx",
  "output_path": "/path/to/output.docx",
  "versions": [{
    "name": "HCI6.11.6",
    "priority": "高优先级",
    "summary": "一句话进展文本",
    "newP1Count": 0,
    "totalP1Count": 6,
    "closedCount": 0,
    "testingFeatures": "内核测试套、...",
    "blockingPoints": [{"blocking":"...","impact":"...","owner":"...","duration":"...","current":"...","notes":"..."}],
    "trendDescription": "问题发现趋势文字",
    "trendImagePath": "/reports/xxx.png",
    "newIssues": [{"number":1,"key":"2026xxx","summary":"问题","severity":"P2","creator":"张三","status":"new","module":"E03.xxx","team":"aNet6.11.6","assignee":"李四"}],
    "executingItems": [{"category":"内核测试套","items":"...","plan":"...","isBlocking":"否","notes":""}]
  }],
  "executePlans": "详细执行计划见：\n..."
}
"""

import sys
import json
import os
import copy

try:
    from docx import Document
    from docx.shared import Inches, Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
except ImportError:
    print(json.dumps({"success": False, "error": "python-docx 未安装，请执行: pip install python-docx"}, ensure_ascii=False))
    sys.exit(1)


def generate_weekly_report(data):
    """根据模版和数据生成周报"""
    template_path = data.get("template_path", "")
    output_path = data.get("output_path", "")
    versions = data.get("versions", [])
    execute_plans = data.get("executePlans", "")

    if not template_path or not os.path.exists(template_path):
        return {"success": False, "error": f"模版文件不存在: {template_path}"}
    if not versions:
        return {"success": False, "error": "versions 不能为空"}

    doc = Document(template_path)

    # 构建版本摘要段落（替换模版前两个版本段落）
    _fill_version_summaries(doc, versions)

    # 构建阻塞点表格
    _fill_blocking_tables(doc, versions)

    # 填充问题概览区域
    _fill_issue_overview(doc, versions)

    # 填充测试执行区域
    _fill_execution(doc, versions, execute_plans)

    # 保存
    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    doc.save(output_path)

    return {"success": True, "output_path": output_path}


def _fill_version_summaries(doc, versions):
    """替换版本头部摘要段落"""
    summary_indices = []
    for i, para in enumerate(doc.paragraphs):
        if para.style and para.style.name in ('Normal (Web)', 'Normal'):
            text = para.text.strip()
            # 匹配模版中的版本标题行，如 "HCI6.11.6（高优先级）"
            for v in versions:
                if v.get('name', '') in text:
                    # 版本标题行及其下一行（一句话进展）需要更新
                    if i + 1 < len(doc.paragraphs):
                        next_para = doc.paragraphs[i + 1]
                        if '一句话进展' in next_para.text or 'P1' in next_para.text:
                            summary_indices.append((i, i + 1, v))
                            break

    # 替换找到的摘要
    for title_idx, summary_idx, v in summary_indices:
        # 更新标题
        title_para = doc.paragraphs[title_idx]
        priority = v.get('priority', '')
        title_para.clear()
        run = title_para.add_run(f"{v['name']}（{priority}）")

        # 更新一句话进展
        summary_para = doc.paragraphs[summary_idx]
        summary_para.clear()
        new_p1 = v.get('newP1Count', 0)
        total_p1 = v.get('totalP1Count', 0)
        closed = v.get('closedCount', 0)
        features = v.get('testingFeatures', '')
        run = summary_para.add_run(
            f"一句话进展：本周新增P1问题{new_p1}个，累计有效P1问题{total_p1}个。回归闭环问题{closed}个。"
            + (f"当前正在执行测试的特性：{features}。" if features else "")
        )


def _fill_blocking_tables(doc, versions):
    """填充阻塞点表格（Table 0, Table 1 分别对应两个版本）"""
    blocking_tables = []
    for i, table in enumerate(doc.tables):
        # 检查表头是否为阻塞点格式
        header_cells = [cell.text.strip() for cell in table.rows[0].cells]
        if '阻塞点' in header_cells and '阻塞影响' in header_cells:
            blocking_tables.append(i)

    for idx, v in enumerate(versions):
        if idx >= len(blocking_tables):
            break
        table = doc.tables[blocking_tables[idx]]
        # 清除现有数据行（保留表头）
        while len(table.rows) > 1:
            _remove_row(table, 1)
        # 填入新数据
        points = v.get('blockingPoints', [])
        for p_idx, bp in enumerate(points):
            row = table.add_row()
            cells = row.cells
            cells[0].text = str(p_idx + 1)
            cells[1].text = bp.get('blocking', '')
            cells[2].text = bp.get('impact', '')
            cells[3].text = bp.get('owner', '')
            cells[4].text = bp.get('duration', '')
            cells[5].text = bp.get('current', '')
            cells[6].text = bp.get('notes', '')

        # 如果没有阻塞点，保留空行
        if not points:
            if len(table.rows) > 1:
                row = table.rows[1]
                for cell in row.cells:
                    cell.text = ''


def _remove_row(table, row_idx):
    """删除表格中的行"""
    row = table.rows[row_idx]
    tbl = table._tbl
    tbl.remove(row._tr)


def _fill_issue_overview(doc, versions):
    """填充问题概览区域：趋势文字 + 趋势图 + 问题表"""
    # 找到"问题发现趋势"段落和对应的"近一周期新问题"段落
    trend_indices = {}  # {version_idx: {'trend_desc': para_idx, 'trend_table': table_idx}}
    current_version = None

    for i, para in enumerate(doc.paragraphs):
        text = para.text.strip()
        # 检测版本子标题 (Heading 2)，如 "HCI6.11.6", "HCI6.12.0"
        if para.style and para.style.name == 'Heading 2':
            for v_idx, v in enumerate(versions):
                if v.get('name', '') in text:
                    current_version = v_idx
                    trend_indices.setdefault(v_idx, {})
                    break
        elif para.style and para.style.name == 'Heading 3' and '问题发现趋势' in text:
            if current_version is not None:
                trend_indices.setdefault(current_version, {})['trend_desc_heading'] = i
        elif '问题发现趋势' in text and para.style and para.style.name != 'Heading 3':
            # 这是趋势描述文本
            if current_version is not None:
                trend_indices.setdefault(current_version, {})['trend_desc'] = i

    # 更新趋势描述段落
    for v_idx, indices in trend_indices.items():
        if v_idx >= len(versions):
            continue
        v = versions[v_idx]
        desc_para_idx = indices.get('trend_desc')
        if desc_para_idx is not None:
            para = doc.paragraphs[desc_para_idx]
            para.clear()
            para.add_run(v.get('trendDescription', ''))

        # 插入趋势图（在趋势描述段落后面）
        img_path = v.get('trendImagePath', '')
        if img_path and os.path.exists(img_path):
            insert_idx = desc_para_idx + 1 if desc_para_idx is not None else None
            if insert_idx is not None:
                # 在段落后插入图片段落
                para = doc.paragraphs[insert_idx]
                if not para.text.strip():  # 空段落可用于插入图片
                    para.clear()
                    run = para.add_run()
                    run.add_picture(img_path, width=Inches(5.5))

    # 填充新问题表格
    issue_tables = []
    for i, table in enumerate(doc.tables):
        header_cells = [cell.text.strip() for cell in table.rows[0].cells]
        if '概要描述' in header_cells and '严重性' in header_cells and '当前处理人' in header_cells:
            issue_tables.append(i)

    for v_idx, v in enumerate(versions):
        if v_idx >= len(issue_tables):
            break
        table = doc.tables[issue_tables[v_idx]]
        issues = v.get('newIssues', [])

        # 清除数据行
        while len(table.rows) > 1:
            _remove_row(table, 1)

        # 填入问题数据
        for i_idx, issue in enumerate(issues):
            row = table.add_row()
            cells = row.cells
            cells[0].text = str(issue.get('number', i_idx + 1))
            cells[1].text = str(issue.get('key', ''))
            cells[2].text = str(issue.get('summary', ''))
            cells[3].text = str(issue.get('severity', ''))
            cells[4].text = str(issue.get('creator', ''))
            cells[5].text = str(issue.get('status', ''))
            cells[6].text = str(issue.get('module', ''))
            cells[7].text = str(issue.get('team', ''))
            cells[8].text = str(issue.get('assignee', ''))


def _fill_execution(doc, versions, execute_plans):
    """填充测试执行区域"""
    # 找到"执行计划"段落
    for i, para in enumerate(doc.paragraphs):
        if para.style and para.style.name == 'Heading 2' and '执行计划' in para.text:
            # 在此段落后插入执行计划链接
            if execute_plans and i + 1 < len(doc.paragraphs):
                next_para = doc.paragraphs[i + 1]
                next_para.clear()
                next_para.add_run(execute_plans)
            break

    # 填充"正在执行"表格
    exec_tables = []
    for i, table in enumerate(doc.tables):
        header_cells = [cell.text.strip() for cell in table.rows[0].cells]
        if '执行项类别' in header_cells and '下一步计划' in header_cells:
            exec_tables.append(i)

    for v_idx, v in enumerate(versions):
        if v_idx >= len(exec_tables):
            break
        table = doc.tables[exec_tables[v_idx]]
        items = v.get('executingItems', [])

        # 清除数据行
        while len(table.rows) > 1:
            _remove_row(table, 1)

        # 填入执行项
        for e_idx, item in enumerate(items):
            row = table.add_row()
            cells = row.cells
            cells[0].text = str(item.get('category', ''))
            cells[1].text = str(item.get('items', ''))
            cells[2].text = str(item.get('plan', ''))
            cells[3].text = str(item.get('isBlocking', '否'))
            cells[4].text = str(item.get('notes', ''))


def main():
    try:
        input_data = sys.stdin.read()
        data = json.loads(input_data)
        result = generate_weekly_report(data)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except json.JSONDecodeError as e:
        print(json.dumps({"success": False, "error": f"JSON 解析失败: {e}"}, ensure_ascii=False))
        sys.exit(1)
    except Exception as e:
        print(json.dumps({"success": False, "error": str(e)}, ensure_ascii=False))
        sys.exit(1)


if __name__ == "__main__":
    main()
