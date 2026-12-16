# Confluence Wiki Markup 速查表

用于 `wiki` representation 写入时的语法参考。

## 标题

```
h1. 一级标题
h2. 二级标题
h3. 三级标题
h4. 四级标题
h5. 五级标题
h6. 六级标题
```

## 文本格式

```
*加粗*
_斜体_
??强调??
-delete-
+下划线+
^上标^
~下标~
```

## 列表

```
* 无序列表项
** 嵌套无序项
*** 更深嵌套

# 有序列表项
## 嵌套有序项
### 更深嵌套

# 混合列表
#* 有序下嵌套无序
*# 无序下嵌套有序
```

## 链接

```
[链接文字|https://example.com]
[https://example.com]          # 直接显示URL
[页面名称]                     # 链接到同空间页面
[空间key:页面标题]             # 跨空间链接
```

## 表格

```
||标题1||标题2||标题3||
|数据1|数据2|数据3|
|数据4|数据5|数据6|
```

## 代码块

```
{code:bash}
#!/bin/bash
echo "hello"
{code}

{code:java|title=MyClass.java}
public class MyClass { }
{code}

{code}
无语言标注的代码块
{code}
```

## 引用块

```
{quote}
引用的文本内容
{quote}
```

## 分隔线

```
----
```

## 常用宏

```
{toc}                          # 目录
{info}提示信息{info}            # 信息框（蓝色）
{warning}警告信息{warning}      # 警告框（红色）
{note}注意信息{note}            # 注意框（黄色）
{tip}建议信息{tip}              # 建议框（绿色）
{panel}面板内容{panel}          # 通用面板

{color:red}红色文字{color}     # 颜色
{noformat}预格式化文本{noformat} # 预格式化（无语法高亮）

{expand:点击展开}
折叠的内容
{expand}

{section}
{column:width=50%}左栏{column}
{column:width=50%}右栏{column}
{section}
```

## 图片

```
!image.png!
!image.png|width=300!
!image.png|thumbnail!
```

## Markdown vs Wiki Markup 对照

| Markdown | Wiki Markup | 说明 |
|----------|-------------|------|
| `# 标题` | `h1. 标题` | 标题 |
| `**加粗**` | `*加粗*` | 加粗 |
| `*斜体*` | `_斜体_` | 斜体 |
| `[文字](url)` | `[文字\|url]` | 链接 |
| `- 列表项` | `* 列表项` | 无序列表 |
| `1. 列表项` | `# 列表项` | 有序列表 |
| `` ```code``` `` | `{code}code{code}` | 代码块 |
| `> 引用` | `{quote}引用{quote}` | 引用块 |
| `---` | `----` | 分隔线 |
| `\|表头\|表头\|` | `\|\|表头\|\|表头\|\|` | 表格标题行 |
| `\|数据\|数据\|` | `\|数据\|数据\|` | 表格数据行 |
