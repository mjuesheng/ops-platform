#!/usr/bin/env node
'use strict';

/**
 * UI 组件库约束检查（重构方案 v5 §8.1「只能用组件库」守卫）
 *
 * 解决什么问题：
 *   页面/组件迁到 Vue 后，容易重新出现"自己设计控件和样式"：手写 <table>、
 *   class="btn/modal/dropdown/pagination"、在 <style> 里写死颜色/圆角/阴影/字号/字重、
 *   另起 CSS 文件、整包注册或私有路径导入 naive-ui。代码评审靠人眼看容易漏，
 *   所以用脚本在提交前机器检查。
 *
 * 扫描范围（默认，相对 HEAD 的工作区改动）：
 *   - frontend/src/**、Web_UI/** 中的新增/改动行；
 *   - 未跟踪的新文件整文件扫描；
 *   - 排除 Web_UI/console-assets/**（构建产物）、node_modules、dist；
 *   - 测试文件（*.test.* / *.spec.*，含 .vue）不查手写标签/类名，只查 .vue 的样式块；
 *   - 只检查新增/改动行，不要求清理历史 legacy 文件；新增 CSS 文件单独拦截（校验"新增"本身）。
 *
 * 规则（v5 §8.1）：
 *   1. 禁止手写表格标签（<table>/<thead>/<tbody>/<tr>/<td>/<th>，含多行开始标签）与手绘类名
 *      （class / :class 中出现 btn / modal / dropdown / pagination 开头的类名）→ 必须用 naive-ui；
 *   2. .vue 的样式块中禁止写死颜色、背景、圆角、阴影、字号、字重（含 font 简写，须用 var(--...)）；
 *      颜色字面量（#hex、rgb()/rgba()/hsl()/hsla()）或命名色在 var() 之外出现即拦截；
 *      多行声明只改了值所在行也会被拦（按声明覆盖的行区间判定）；
 *   3. 禁止新增样式文件（.css/.scss/.sass/.less）；
 *   4. 禁止整包注册 naive-ui（app.component('N...')）或从内部路径私有导入（.../ui/N...、.../components/N...）。
 *   机器初筛按行判断：注释或字符串里出现同样的写法也会被拦，需要时人工复核对齐语义。
 *
 * 用法：
 *   node scripts/check_ui_kit.js     # 校验工作区相对 HEAD 的新增/改动（在仓库内任意子目录执行均可）
 * 退出码：0 通过；1 发现违规；2 执行失败（非 git 仓库、git 命令异常等）
 *
 * 例外：确需自研控件/样式时在 docs/standards/开发规范.md 评审登记白名单后再实现，不绕过本脚本。
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const SCAN_ROOTS = ['frontend/src/', 'Web_UI/'];
const EXCLUDED_PREFIXES = ['Web_UI/console-assets/', 'node_modules/', 'dist/'];
const TEXT_EXT = /\.(?:vue|ts|tsx|js|jsx|html)$/i;
const TEST_FILE = /\.(?:test|spec)\.(?:ts|tsx|js|jsx|vue)$/i;
const STYLE_EXT = /\.(?:css|scss|sass|less)$/i;
const VUE_EXT = /\.vue$/i;

const RULE = {
  handwritten: '手写控件/表格',
  hardcodedStyle: '硬编码设计值',
  newCss: '新增 CSS 文件',
  naiveImport: 'naive-ui 非规范导入',
};

// 标签名后允许空白、`>` 或行尾（多行开始标签 <table 换行接属性也能拦到）
const HANDWRITTEN_TAG_SOURCE = '<\\s*(?:table|thead|tbody|tr|td|th)(?=[\\s>]|$)';
const HANDWRITTEN_TAG_RE = new RegExp(HANDWRITTEN_TAG_SOURCE, 'i');
const CLASS_ATTR_SOURCE = '(^|[\\s<])(?:v-bind:class|:class|class)\\s*=\\s*(["\'])([\\s\\S]*?)\\2';
const CLASS_ATTR_RE = new RegExp(CLASS_ATTR_SOURCE, 'gi');
const HANDWRITTEN_CLASS_PREFIXES = ['btn', 'modal', 'dropdown', 'pagination'];
const NAIVE_IMPORT_RE = /app\.component\(\s*['"]N|from\s+['"][^'"]*\/(?:ui|components)\/N[A-Z]/;

const DESIGN_PROPS = new Set([
  'color',
  'background',
  'background-color',
  'border-radius',
  'box-shadow',
  'font',
  'font-size',
  'font-weight',
]);
// 颜色相关属性才检查命名色，避免把其它属性的合法关键字当成颜色
const COLOR_PROP_RE = /^(?:color|background|background-color|border|border-(?:top|right|bottom|left)(?:-color)?|border-color|outline|outline-color|box-shadow|text-shadow|fill|stroke|caret-color|accent-color)$/i;
const NAMED_COLORS = new Set([
  'aliceblue', 'antiquewhite', 'aqua', 'aquamarine', 'azure', 'beige', 'bisque', 'black',
  'blanchedalmond', 'blue', 'blueviolet', 'brown', 'burlywood', 'cadetblue', 'chartreuse',
  'chocolate', 'coral', 'cornflowerblue', 'cornsilk', 'crimson', 'cyan', 'darkblue', 'darkcyan',
  'darkgoldenrod', 'darkgray', 'darkgreen', 'darkgrey', 'darkkhaki', 'darkmagenta',
  'darkolivegreen', 'darkorange', 'darkorchid', 'darkred', 'darksalmon', 'darkseagreen',
  'darkslateblue', 'darkslategray', 'darkslategrey', 'darkturquoise', 'darkviolet', 'deeppink',
  'deepskyblue', 'dimgray', 'dimgrey', 'dodgerblue', 'firebrick', 'floralwhite', 'forestgreen',
  'fuchsia', 'gainsboro', 'ghostwhite', 'gold', 'goldenrod', 'gray', 'green', 'greenyellow',
  'grey', 'honeydew', 'hotpink', 'indianred', 'indigo', 'ivory', 'khaki', 'lavender',
  'lavenderblush', 'lawngreen', 'lemonchiffon', 'lightblue', 'lightcoral', 'lightcyan',
  'lightgoldenrodyellow', 'lightgray', 'lightgreen', 'lightgrey', 'lightpink', 'lightsalmon',
  'lightseagreen', 'lightskyblue', 'lightslategray', 'lightslategrey', 'lightsteelblue',
  'lightyellow', 'lime', 'limegreen', 'linen', 'magenta', 'maroon', 'mediumaquamarine',
  'mediumblue', 'mediumorchid', 'mediumpurple', 'mediumseagreen', 'mediumslateblue',
  'mediumspringgreen', 'mediumturquoise', 'mediumvioletred', 'midnightblue', 'mintcream',
  'mistyrose', 'moccasin', 'navajowhite', 'navy', 'oldlace', 'olive', 'olivedrab', 'orange',
  'orangered', 'orchid', 'palegoldenrod', 'palegreen', 'paleturquoise', 'palevioletred',
  'papayawhip', 'peachpuff', 'peru', 'pink', 'plum', 'powderblue', 'purple', 'rebeccapurple',
  'red', 'rosybrown', 'royalblue', 'saddlebrown', 'salmon', 'sandybrown', 'seagreen',
  'seashell', 'sienna', 'silver', 'skyblue', 'slateblue', 'slategray', 'slategrey', 'snow',
  'springgreen', 'steelblue', 'tan', 'teal', 'thistle', 'tomato', 'turquoise', 'violet',
  'wheat', 'white', 'whitesmoke', 'yellow', 'yellowgreen',
]);
// 关键字不算固定颜色
const SAFE_COLOR_KEYWORDS = new Set([
  'transparent', 'inherit', 'currentcolor', 'initial', 'unset', 'revert', 'revert-layer', 'none',
]);
// 允许的字面量关键字：不属于"固定设计值"
const SAFE_VALUES = new Set([
  'transparent',
  'inherit',
  'currentcolor',
  'none',
  'initial',
  'unset',
  'auto',
  'normal',
  'bold',
  'bolder',
  'lighter',
  '0',
  '0px',
  '0%',
]);
const VAR_CALL_RE = /var\(/i;

function toPosix(value) {
  return String(value || '').replace(/\\/g, '/');
}

function isScannedPath(relPath) {
  const rel = toPosix(relPath).replace(/^\.\//, '');
  if (!SCAN_ROOTS.some((root) => rel.startsWith(root))) return false;
  if (EXCLUDED_PREFIXES.some((prefix) => rel.startsWith(prefix))) return false;
  return true;
}

function isHandwrittenClassToken(token) {
  const lower = String(token || '').toLowerCase();
  return HANDWRITTEN_CLASS_PREFIXES.some(
    (prefix) => lower === prefix || lower.startsWith(`${prefix}-`) || lower.startsWith(`${prefix}_`),
  );
}

/** 从 class / :class 属性值里取标识符 token，命中 btn/modal/dropdown/pagination 即视为手绘控件类名。 */
function hasHandwrittenClass(line) {
  const text = String(line || '');
  CLASS_ATTR_RE.lastIndex = 0;
  let match = CLASS_ATTR_RE.exec(text);
  while (match) {
    const tokens = match[3].match(/[A-Za-z_][\w-]*/g) || [];
    if (tokens.some((token) => isHandwrittenClassToken(token))) return true;
    match = CLASS_ATTR_RE.exec(text);
  }
  return false;
}

function checkMarkupLine(text) {
  const hits = [];
  const line = String(text || '');
  if (HANDWRITTEN_TAG_RE.test(line)) {
    hits.push({ rule: RULE.handwritten, message: '手写表格标签，请改用 naive-ui 的 NDataTable' });
  }
  if (hasHandwrittenClass(line)) {
    hits.push({
      rule: RULE.handwritten,
      message: '手绘控件类名 class="btn/modal/dropdown/pagination"，请改用 naive-ui 组件',
    });
  }
  return hits;
}

function buildLineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

/** 偏移量 → 1-based 行号（二分查找）。 */
function lineAt(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

/**
 * 整文件扫描手写表格标签与手绘类名（支持跨行的 class/:class 属性），
 * 只对命中行区间里第一处新增/改动行报错。lineNoFilter 为 null 时不做行过滤（整文件）。
 */
function scanMarkupText(text, addedLines) {
  const hits = [];
  const full = String(text || '');
  const starts = buildLineStarts(full);
  const pickLine = (from, to) => {
    if (!addedLines) return from;
    for (let lineNo = from; lineNo <= to; lineNo++) {
      if (addedLines.has(lineNo)) return lineNo;
    }
    return 0;
  };
  const seenTagLines = new Set();
  const tagRe = new RegExp(HANDWRITTEN_TAG_SOURCE, 'gi');
  let tagMatch = tagRe.exec(full);
  while (tagMatch) {
    const line = lineAt(starts, tagMatch.index);
    if (!seenTagLines.has(line)) {
      const reportLine = pickLine(line, line);
      if (reportLine) {
        seenTagLines.add(line);
        hits.push({ line: reportLine, rule: RULE.handwritten, message: '手写表格标签，请改用 naive-ui 的 NDataTable' });
      }
    }
    tagMatch = tagRe.exec(full);
  }
  const attrRe = new RegExp(CLASS_ATTR_SOURCE, 'gi');
  const seenClassLines = new Set();
  let attrMatch = attrRe.exec(full);
  while (attrMatch) {
    const tokens = attrMatch[3].match(/[A-Za-z_][\w-]*/g) || [];
    if (tokens.some((token) => isHandwrittenClassToken(token))) {
      // 行区间从属性名位置起算（匹配可能从上一行行尾的换行符开始）
      const nameStart = attrMatch.index + attrMatch[1].length;
      const from = lineAt(starts, nameStart);
      const to = lineAt(starts, Math.max(nameStart, attrMatch.index + attrMatch[0].length - 1));
      const reportLine = pickLine(from, to);
      if (reportLine && !seenClassLines.has(reportLine)) {
        seenClassLines.add(reportLine);
        hits.push({
          line: reportLine,
          rule: RULE.handwritten,
          message: '手绘控件类名 class="btn/modal/dropdown/pagination"，请改用 naive-ui 组件',
        });
      }
    }
    attrMatch = attrRe.exec(full);
  }
  hits.sort((a, b) => a.line - b.line);
  return hits;
}

function checkImportLine(text) {
  const line = String(text || '');
  if (!NAIVE_IMPORT_RE.test(line)) return [];
  return [{
    rule: RULE.naiveImport,
    message: 'naive-ui 请按需具名导入（import { NButton } from "naive-ui"），禁止整包注册或私有路径导入',
  }];
}

/**
 * 从 startIndex 处的函数调用 `name(...)` 找到配对的右括号之后的位置（支持嵌套括号）；
 * 未闭合时返回文本长度。找不到 `(` 时返回 startIndex + 1。
 */
function skipFunctionCall(text, startIndex) {
  let open = -1;
  for (let i = startIndex; i < text.length; i++) {
    if (text[i] === '(') {
      open = i;
      break;
    }
  }
  if (open === -1) return startIndex + 1;
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

/** 去掉 var(...)/url(...) 函数调用（含嵌套括号），避免把令牌与 url 里的字面量当成写死颜色。 */
function stripCssFunctions(value, names) {
  const text = String(value || '');
  const pattern = new RegExp(`(?:${names})\\(`, 'gi');
  let out = '';
  let index = 0;
  while (index < text.length) {
    const rest = text.slice(index);
    pattern.lastIndex = 0;
    const match = pattern.exec(rest);
    if (!match) {
      out += rest;
      break;
    }
    const start = index + match.index;
    out += text.slice(index, start);
    index = skipFunctionCall(text, start);
  }
  return out;
}

function stripVarCalls(value) {
  return stripCssFunctions(value, 'var');
}

/**
 * 判断值里是否有写死的颜色字面量：
 *  - `#hex` 出现在 var() 之外即算（var(--x, #fff) 里的 #fff 属主题兜底，放行）；
 *  - rgb()/rgba()/hsl()/hsla() 调用内部含 var() 时视为令牌拼装（如 rgb(var(--r) var(--g) var(--b))、
 *    rgba(var(--r), var(--g), var(--b), .5)、rgb(from var(--c) r g b / 50%)），放行；否则算写死颜色。
 */
function hasHardcodedColor(value) {
  const text = String(value || '');
  let i = 0;
  while (i < text.length) {
    if (/^(?:var|url)\(/i.test(text.slice(i))) {
      i = skipFunctionCall(text, i);
      continue;
    }
    if (text[i] === '#') {
      if (/^#[0-9a-fA-F]{3,8}\b/.test(text.slice(i))) return true;
    } else if (!/[A-Za-z0-9_-]/.test(text[i - 1] || '')) {
      const fnMatch = /^(?:rgba?|hsla?)\(/i.exec(text.slice(i));
      if (fnMatch) {
        const end = skipFunctionCall(text, i);
        const open = text.indexOf('(', i);
        const content = open === -1 ? '' : text.slice(open + 1, Math.max(open + 1, end - 1));
        if (!VAR_CALL_RE.test(content)) return true;
        i = end;
        continue;
      }
    }
    i++;
  }
  return false;
}

function checkStyleDeclaration(prop, rawValue) {
  const propName = String(prop || '').toLowerCase();
  const value = String(rawValue || '')
    .replace(/!important\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!value) return null;
  if (hasHardcodedColor(value)) {
    return { rule: RULE.hardcodedStyle, message: `硬编码颜色 ${propName}: ${value}（请使用主题令牌 var(--...)）` };
  }
  if (COLOR_PROP_RE.test(propName)) {
    // 命名色检查排除 var(...) 与 url(...) 里的内容（如 url(/img/white-arrow.svg)）
    const outsideFunctions = stripCssFunctions(value, 'var|url');
    const names = (outsideFunctions.match(/[A-Za-z]+/g) || []).filter((token) => {
      const lower = token.toLowerCase();
      return NAMED_COLORS.has(lower) && !SAFE_COLOR_KEYWORDS.has(lower);
    });
    if (names.length) {
      return {
        rule: RULE.hardcodedStyle,
        message: `硬编码颜色 ${propName}: ${value}（请使用主题令牌 var(--...)）`,
      };
    }
  }
  if (VAR_CALL_RE.test(value)) return null;
  if (!DESIGN_PROPS.has(propName)) return null;
  if (SAFE_VALUES.has(value.toLowerCase())) return null;
  return {
    rule: RULE.hardcodedStyle,
    message: `硬编码设计值 ${propName}: ${value}（请使用主题令牌 var(--...)）`,
  };
}

function parseStyleRanges(lines) {
  const ranges = [];
  let open = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lower = line.toLowerCase();
    if (!open) {
      const openIndex = lower.indexOf('<style');
      if (openIndex === -1) continue;
      const openMatch = /<style\b([^>]*)>/i.exec(line);
      if (!openMatch) continue;
      const closeAfterOpen = lower.indexOf('</style', openIndex + openMatch[0].length);
      const scoped = /\bscoped\b/i.test(openMatch[1]);
      if (closeAfterOpen !== -1) {
        ranges.push({ startLine: i + 1, endLine: i + 1, scoped });
        continue;
      }
      open = { startLine: i + 1, scoped };
    } else if (lower.includes('</style')) {
      ranges.push({ startLine: open.startLine, endLine: i + 1, scoped: open.scoped });
      open = null;
    }
  }
  if (open) ranges.push({ startLine: open.startLine, endLine: lines.length, scoped: open.scoped });
  return ranges;
}

/** 去掉样式块中的块注释（跨行状态），返回清理后的行文本及新状态。 */
function stripCssComments(line, state) {
  let inComment = state.inComment;
  let cleaned = '';
  let i = 0;
  while (i < line.length) {
    if (inComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        i = line.length;
        break;
      }
      inComment = false;
      i = end + 2;
    } else {
      const start = line.indexOf('/*', i);
      if (start === -1) {
        cleaned += line.slice(i);
        break;
      }
      cleaned += line.slice(i, start);
      inComment = true;
      i = start + 2;
    }
  }
  return { cleaned, state: { inComment } };
}

/**
 * 扫描 .vue 样式块范围内的声明（支持跨行声明与块注释），返回每处硬编码设计值及其行区间
 * （startLine..endLine）。调用方按"行区间内有新增/改动行"判定并取第一处新增行报错，
 * 这样多行声明只改了值所在行也能被拦下。
 */
function scanStyleLines(lines, ranges) {
  const violations = [];
  for (const range of ranges) {
    let commentState = { inComment: false };
    let buffer = '';
    let startLine = 0;
    let endLine = 0;
    const flush = () => {
      const decl = buffer.replace(/\s+/g, ' ').trim();
      const from = startLine;
      const to = endLine || startLine;
      buffer = '';
      startLine = 0;
      endLine = 0;
      if (!decl) return;
      const match = /^([-\w]+)\s*:\s*([\s\S]+)$/.exec(decl);
      if (!match) return;
      const hit = checkStyleDeclaration(match[1], match[2]);
      if (hit) violations.push({ line: from, endLine: to, ...hit, text: decl });
    };
    const end = Math.min(range.endLine, lines.length);
    for (let i = range.startLine - 1; i < end; i++) {
      const { cleaned, state } = stripCssComments(lines[i], commentState);
      commentState = state;
      if (!cleaned.trim()) continue;
      // 行注释（SCSS/Less 场景）直接跳过
      if (cleaned.trim().startsWith('//')) continue;
      for (const ch of cleaned) {
        if (ch === ';' || ch === '{' || ch === '}') {
          flush();
          continue;
        }
        if (!buffer.trim() && /\s/.test(ch)) continue;
        if (!buffer.trim()) startLine = i + 1;
        buffer += ch;
        endLine = i + 1;
      }
      buffer += ' ';
    }
    flush();
  }
  return violations;
}

function parseUnifiedDiff(diffText) {
  const byFile = new Map();
  let current = null;
  let newLine = 0;
  let inHunk = false;
  for (const raw of String(diffText || '').split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (line.startsWith('diff --git ')) {
      current = null;
      inHunk = false;
      continue;
    }
    if (line.startsWith('+++ ')) {
      let target = line.slice(4).trim();
      if (target === '/dev/null') {
        current = null;
        inHunk = false;
        continue;
      }
      if (target.startsWith('b/')) target = target.slice(2);
      if (target.startsWith('"') && target.endsWith('"')) {
        try {
          target = JSON.parse(target);
        } catch {
          /* 保持原样 */
        }
      }
      current = toPosix(target);
      if (!byFile.has(current)) byFile.set(current, new Map());
      inHunk = false;
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      newLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || !current) continue;
    if (line.startsWith('+')) {
      byFile.get(current).set(newLine, line.slice(1));
      newLine++;
    } else if (line.startsWith(' ')) {
      newLine++;
    }
    // '-' 删除行与 '\ No newline' 不占新文件行号
  }
  return byFile;
}

function git(root, args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function resolveRepoRoot(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']).trim();
  if (!top) throw new Error('不是 git 仓库，无法确定扫描范围');
  return path.resolve(top);
}

function hasHead(root) {
  try {
    git(root, ['rev-parse', '--verify', 'HEAD']);
    return true;
  } catch {
    return false;
  }
}

function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split(/\r?\n/);
  } catch {
    return [];
  }
}

function splitGitPaths(output) {
  return String(output || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => toPosix(line));
}

function collectEntries(root) {
  const headExists = hasHead(root);
  const addedByFile = new Map();
  const newFiles = new Set();
  if (headExists) {
    const diff = git(root, [
      'diff', '--unified=0', '--no-color', '--no-ext-diff', '--diff-filter=ACMR',
      'HEAD', '--', 'frontend/src', 'Web_UI',
    ]);
    for (const [file, lines] of parseUnifiedDiff(diff)) addedByFile.set(file, lines);
    for (const file of splitGitPaths(git(root, [
      'diff', '--name-only', '--diff-filter=A', 'HEAD', '--', 'frontend/src', 'Web_UI',
    ]))) newFiles.add(file);
  }
  for (const file of splitGitPaths(git(root, [
    'ls-files', '--others', '--exclude-standard', '--', 'frontend/src', 'Web_UI',
  ]))) newFiles.add(file);
  // 仓库还没有任何提交（HEAD 不存在）时，所有已跟踪+未跟踪文件按新文件处理
  if (!headExists) {
    for (const file of splitGitPaths(git(root, [
      'ls-files', '--cached', '--others', '--exclude-standard', '--', 'frontend/src', 'Web_UI',
    ]))) newFiles.add(file);
  }

  const candidates = [...new Set([...addedByFile.keys(), ...newFiles])]
    .filter(isScannedPath)
    .sort();
  const entries = [];
  for (const file of candidates) {
    const lines = readLines(path.join(root, file));
    const addedLines = new Map();
    if (newFiles.has(file)) {
      lines.forEach((line, index) => addedLines.set(index + 1, line));
    } else {
      for (const [lineNo, line] of addedByFile.get(file) || []) addedLines.set(lineNo, line);
    }
    entries.push({ file, isNew: newFiles.has(file), lines, addedLines });
  }
  return entries;
}

function scanEntry(entry) {
  const violations = [];
  const { file, isNew, lines, addedLines } = entry;
  if (isNew && STYLE_EXT.test(file)) {
    violations.push({
      file,
      line: 1,
      rule: RULE.newCss,
      message: '不允许新增 CSS 文件，请使用 naive-ui 组件与主题令牌',
      text: '',
    });
    return violations;
  }
  const isText = TEXT_EXT.test(file);
  const isTest = TEST_FILE.test(file);
  const isVue = VUE_EXT.test(file);
  if (isText && !isTest) {
    const markupText = lines.join('\n');
    for (const hit of scanMarkupText(markupText, addedLines)) {
      violations.push({
        file,
        line: hit.line,
        rule: hit.rule,
        message: hit.message,
        text: lines[hit.line - 1] ?? '',
      });
    }
    const ordered = [...addedLines.entries()].sort((a, b) => a[0] - b[0]);
    for (const [lineNo, line] of ordered) {
      for (const hit of checkImportLine(line)) {
        violations.push({ file, line: lineNo, ...hit, text: line });
      }
    }
  }
  if (isVue && lines.length) {
    const ranges = parseStyleRanges(lines);
    if (ranges.length) {
      const styleViolations = scanStyleLines(lines, ranges);
      for (const hit of styleViolations) {
        const from = hit.line;
        const to = hit.endLine || hit.line;
        let reportLine = 0;
        for (let lineNo = from; lineNo <= to; lineNo++) {
          if (addedLines.has(lineNo)) {
            reportLine = lineNo;
            break;
          }
        }
        if (!reportLine) continue;
        violations.push({
          file,
          line: reportLine,
          rule: hit.rule,
          message: hit.message,
          text: hit.text,
        });
      }
    }
  }
  return violations;
}

function scanWorkspace(root) {
  const entries = collectEntries(root);
  const violations = entries.flatMap(scanEntry);
  violations.sort((a, b) => a.file.localeCompare(b.file) || (a.line || 0) - (b.line || 0));
  return { entries, violations };
}

function formatViolation(violation) {
  const where = violation.line ? `${violation.file}:${violation.line}` : violation.file;
  const text = violation.text ? `\n      ${String(violation.text).trim()}` : '';
  return `  ${where}  [${violation.rule}] ${violation.message}${text}`;
}

function main() {
  try {
    const root = resolveRepoRoot(process.cwd());
    const { entries, violations } = scanWorkspace(root);
    if (!violations.length) {
      console.log(
        `[check_ui_kit] 通过：扫描 ${entries.length} 个新增/改动文件（frontend/src、Web_UI），未发现违规`,
      );
      process.exitCode = 0;
      return;
    }
    console.error(`[check_ui_kit] 发现 ${violations.length} 处违规（新增/改动文件，frontend/src、Web_UI）：`);
    for (const violation of violations) console.error(formatViolation(violation));
    console.error('规则：手写 <table>/class="btn|modal|dropdown|pagination" 改用 naive-ui；');
    console.error('      <style> 中颜色/背景/圆角/阴影/字号/字重使用主题令牌 var(--...)；');
    console.error('      禁止新增 CSS 文件；naive-ui 具名导入，禁止整包注册/私有路径导入。');
    process.exitCode = 1;
  } catch (error) {
    console.error(`[check_ui_kit] 执行失败：${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

if (require.main === module) main();

module.exports = {
  RULE,
  isScannedPath,
  checkMarkupLine,
  checkImportLine,
  checkStyleDeclaration,
  hasHardcodedColor,
  hasHandwrittenClass,
  scanMarkupText,
  parseStyleRanges,
  scanStyleLines,
  parseUnifiedDiff,
  collectEntries,
  scanEntry,
  scanWorkspace,
  formatViolation,
  main,
};
