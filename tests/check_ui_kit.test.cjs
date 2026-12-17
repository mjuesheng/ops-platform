'use strict';

/**
 * scripts/check_ui_kit.js 的单元与集成测试（node:test）。
 *
 * 单元测试覆盖各规则判定与 diff 解析；集成测试在临时 git 仓库中验证：
 *   - 只检查新增/改动行，历史 legacy 文件不追究；
 *   - 新增文件的手写控件、硬编码设计值、新增 CSS、naive-ui 非规范导入都会被拦截；
 *   - 构建产物、测试文件不误报；非 git 目录返回 2。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const uiKit = require('../scripts/check_ui_kit.js');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'check_ui_kit.js');

let gitAvailable = true;
try {
  execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
  gitAvailable = false;
}

test('checkMarkupLine：识别手写表格标签与手绘类名，不误报 naive-ui/其他类名', () => {
  const badTags = [
    '<table>',
    '<table class="x">',
    '<table',
    '<thead>',
    '<tbody>',
    '<tr>',
    '<tr class="a">',
    '<td>x</td>',
    '<th scope="col">x</th>',
    '<TABLE><TR><TD>x</TD></TR></TABLE>',
  ];
  for (const line of badTags) {
    assert.ok(
      uiKit.checkMarkupLine(line).some((hit) => hit.rule === uiKit.RULE.handwritten),
      `应拦截：${line}`,
    );
  }
  const badClasses = [
    'class="btn"',
    "class='btn primary'",
    'class="btn modal"',
    'class="primary btn"',
    'class="modal"',
    'class="modal-header"',
    'class="dropdown-menu"',
    'class="pagination"',
    '<div class="btn-group">',
    ':class="{ \'modal\': open }"',
    'v-bind:class="[\'btn\', kind]"',
  ];
  for (const line of badClasses) {
    assert.ok(
      uiKit.checkMarkupLine(line).some((hit) => hit.rule === uiKit.RULE.handwritten),
      `应拦截：${line}`,
    );
  }
  const clean = [
    '<NDataTable :columns="columns" :data="rows" />',
    '<NButton type="primary">保存</NButton>',
    '<table-skeleton />',
    '<track src="x" />',
    'class="kb-search-bar"',
    'class="filter-input"',
    '<div class="sc-table-wrap">',
    'class="tab-btn"',
    'class="action-btn"',
    ':class="{ active: isActive }"',
    "const tag = 'data-table';",
  ];
  for (const line of clean) {
    assert.deepEqual(uiKit.checkMarkupLine(line), [], `不应拦截：${line}`);
  }
});

test('checkImportLine：拦截整包注册与私有路径导入，具名导入通过', () => {
  const bad = [
    "app.component('NButton', NButton);",
    'app.component("NDataTable", NDataTable);',
    "import { NButton } from 'naive-ui/es/ui/NButton';",
    "import { NModal } from './components/NModal';",
  ];
  for (const line of bad) {
    assert.ok(
      uiKit.checkImportLine(line).some((hit) => hit.rule === uiKit.RULE.naiveImport),
      `应拦截：${line}`,
    );
  }
  const clean = [
    "import { NButton, NDataTable } from 'naive-ui';",
    "import type { DataTableColumns } from 'naive-ui';",
    "import Panel from '../../components/Panel.vue';",
  ];
  for (const line of clean) {
    assert.deepEqual(uiKit.checkImportLine(line), [], `不应拦截：${line}`);
  }
});

test('checkStyleDeclaration：颜色/背景/圆角/阴影/字号/字重写死拦截，主题令牌与安全关键字通过', () => {
  const flagged = [
    ['color', '#fff'],
    ['color', 'rgb(1, 2, 3)'],
    ['color', 'red'],
    ['color', 'RED !important'],
    ['background', 'linear-gradient(#fff, #000)'],
    ['background-color', 'rgba(0, 0, 0, 0.5)'],
    ['background', '#fff var(--x)'],
    ['border-radius', '4px'],
    ['border-radius', '50%'],
    ['box-shadow', '0 1px 2px rgba(0, 0, 0, 0.2)'],
    ['box-shadow', '0 2px 6px #000'],
    ['box-shadow', '0 1px 2px red'],
    ['font-size', '12px'],
    ['font-weight', '600'],
    ['font', '14px sans-serif'],
    ['border', '1px solid #ccc'],
    ['border', '1px solid red'],
    ['--n-color', '#fff'],
  ];
  for (const [prop, value] of flagged) {
    const hit = uiKit.checkStyleDeclaration(prop, value);
    assert.ok(hit, `应拦截：${prop}: ${value}`);
    assert.equal(hit.rule, uiKit.RULE.hardcodedStyle);
  }
  const clean = [
    ['color', 'var(--t)'],
    ['color', 'Var(--t)'],
    ['color', 'rgb(var(--r) var(--g) var(--b))'],
    ['color', 'rgba(var(--r), var(--g), var(--b), .5)'],
    ['color', 'hsl(var(--h) var(--s) var(--l))'],
    ['color', 'rgb(from var(--c) r g b / 50%)'],
    ['background', 'transparent'],
    ['background-color', 'var(--surface-solid)'],
    ['border-radius', 'var(--radius)'],
    ['border-radius', '0'],
    ['box-shadow', 'none'],
    ['box-shadow', 'var(--shadow)'],
    ['box-shadow', 'var(--shadow, 0 1px 2px rgba(0, 0, 0, 0.2))'],
    ['font-size', 'var(--font-size)'],
    ['font-weight', 'inherit'],
    ['font', 'inherit'],
    ['color', 'inherit'],
    ['background', 'var(--c, #fff)'],
    ['border', '1px solid transparent'],
    ['fill', 'url(#red)'],
    ['fill', 'url(/img/white-arrow.svg)'],
    ['padding', '12px'],
    ['gap', '8px'],
    ['width', '100%'],
    ['--n-box-shadow-focus', 'var(--shadow)'],
  ];
  for (const [prop, value] of clean) {
    assert.equal(uiKit.checkStyleDeclaration(prop, value), null, `不应拦截：${prop}: ${value}`);
  }
});

test('parseStyleRanges/scanStyleLines：只扫描样式块、支持跨行声明与注释、给出正确行号', () => {
  const lines = [
    '<template><div /></template>',
    '<style scoped>',
    '.ok {',
    '  color: var(--t);',
    '  padding: 12px;',
    '}',
    '.bad {',
    '  color: #fff;',
    '  border-radius: 4px;',
    '  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);',
    '  font-size: 12px;',
    '  font-weight: 600;',
    '}',
    '.multi {',
    '  box-shadow:',
    '    0 2px 6px #000;',
    '}',
    '.deep :deep(.x) { color: #fff; }',
    '.comments {',
    '  /* color: #000; */',
    '  /* border-radius: 99px;',
    '     box-shadow: 0 0 1px #fff; */',
    '  background: transparent;',
    '}',
    '</style>',
    '<style>',
    '.global { color: #111; }',
    '</style>',
  ];
  const ranges = uiKit.parseStyleRanges(lines);
  assert.equal(ranges.length, 2);
  assert.deepEqual(ranges[0], { startLine: 2, endLine: 25, scoped: true });
  assert.deepEqual(ranges[1], { startLine: 26, endLine: 28, scoped: false });

  const violations = uiKit.scanStyleLines(lines, ranges);
  const summary = violations.map((item) => `${item.line}:${item.message.split(' ')[0]}`);
  assert.deepEqual(summary, [
    '8:硬编码颜色',
    '9:硬编码设计值',
    '10:硬编码颜色',
    '11:硬编码设计值',
    '12:硬编码设计值',
    '15:硬编码颜色',
    '18:硬编码颜色',
    '27:硬编码颜色',
  ]);
  // 每个违规都带定位文本与行区间，方便直接修改；多行声明覆盖 startLine..endLine
  for (const item of violations) assert.ok(item.text && item.text.length > 0);
  const multiLine = violations.find((item) => item.line === 15);
  assert.equal(multiLine.endLine, 16);
  assert.equal(violations.find((item) => item.line === 8).endLine, 8);
});

test('parseUnifiedDiff：按新文件行号提取新增行，忽略删除行与上下文', () => {
  const diff = [
    'diff --git a/frontend/src/A.vue b/frontend/src/A.vue',
    'index 1111111..2222222 100644',
    '--- a/frontend/src/A.vue',
    '+++ b/frontend/src/A.vue',
    '@@ -10,3 +10,4 @@',
    ' keep line 10',
    '-old line 11',
    '+new line 11',
    '+new line 12',
    ' context line 13',
    'diff --git a/Web_UI/app.html b/Web_UI/app.html',
    'index 3333333..4444444 100644',
    '--- a/Web_UI/app.html',
    '+++ b/Web_UI/app.html',
    '@@ -57,1 +57,1 @@',
    '-<link href="old">',
    '+<link href="new">',
    'diff --git a/frontend/src/Deleted.vue b/frontend/src/Deleted.vue',
    'deleted file mode 100644',
    '--- a/frontend/src/Deleted.vue',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-<table>',
    '-</table>',
  ].join('\n');
  const byFile = uiKit.parseUnifiedDiff(diff);
  assert.deepEqual([...byFile.get('frontend/src/A.vue').entries()], [
    [11, 'new line 11'],
    [12, 'new line 12'],
  ]);
  assert.deepEqual([...byFile.get('Web_UI/app.html').entries()], [[57, '<link href="new">']]);
  assert.equal(byFile.has('frontend/src/Deleted.vue'), false);
});

test('scanMarkupText：跨行的 class/:class 属性只在新增行命中的区间报错，未新增则忽略', () => {
  const text = [
    '<template>',
    '  <div',
    '    class="btn',
    '      primary">',
    '  </div>',
    '  <span :class="{',
    "    'modal': open,",
    '  }"></span>',
    '</template>',
  ].join('\n');

  const all = uiKit.scanMarkupText(text, null);
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((hit) => hit.line), [3, 6]);
  assert.ok(all.every((hit) => hit.rule === uiKit.RULE.handwritten));

  // 只有值行（第 4 行）是新增行时，跨行属性仍会在第 4 行报错
  const valueLineOnly = uiKit.scanMarkupText(text, new Map([[4, '      primary">']]));
  assert.deepEqual(valueLineOnly.map((hit) => hit.line), [4]);

  // 新增行不落在属性区间内则不报
  const unrelatedLine = uiKit.scanMarkupText(text, new Map([[10, 'x']]));
  assert.deepEqual(unrelatedLine, []);

  // 多行手写表格开始标签：开始标签所在行命中即报
  const multiTag = '<template>\n  <table\n    class="x">\n';
  assert.deepEqual(
    uiKit.scanMarkupText(multiTag, new Map([[2, '  <table']])).map((hit) => hit.line),
    [2],
  );
  assert.deepEqual(uiKit.scanMarkupText(multiTag, new Map([[3, '    class="x">']])), []);

  // 列 0 的跨行属性：报告行从属性名所在行起算，而不是上一行
  const col0 = '<template>\n<div\n:class="{\n\'modal\': x\n}">';
  const col0All = uiKit.scanMarkupText(col0, null);
  assert.equal(col0All.length, 1);
  assert.equal(col0All[0].line, 3);

  // 同一行里多个手绘 class 属性只告警一次
  const sameLine = '<div class="btn"><span class="modal"></span></div>';
  const sameLineHits = uiKit.scanMarkupText(sameLine, null);
  assert.equal(sameLineHits.length, 1);
  assert.equal(sameLineHits[0].line, 1);
});

test('isScannedPath：只扫描 frontend/src 与 Web_UI，排除构建产物', () => {
  assert.equal(uiKit.isScannedPath('frontend/src/modules/a/A.vue'), true);
  assert.equal(uiKit.isScannedPath('frontend/src/api/client.ts'), true);
  assert.equal(uiKit.isScannedPath('Web_UI/pages/ops.js'), true);
  assert.equal(uiKit.isScannedPath('Web_UI/app.html'), true);
  assert.equal(uiKit.isScannedPath('Web_UI/console-assets/console.js'), false);
  assert.equal(uiKit.isScannedPath('tests/api/a.test.js'), false);
  assert.equal(uiKit.isScannedPath('scripts/check_ui_kit.js'), false);
  assert.equal(uiKit.isScannedPath('docs/standards/开发规范.md'), false);
  assert.equal(uiKit.isScannedPath('node_modules/x/index.js'), false);
});

function git(dir, args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=qa', '-c', 'user.email=qa@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-ui-kit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'core.eol', 'lf']);
  fs.mkdirSync(path.join(dir, 'frontend', 'src'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'Web_UI', 'pages'), { recursive: true });
  // 历史遗留文件：包含手写控件，但已提交基线，不应被追责
  fs.writeFileSync(
    path.join(dir, 'frontend', 'src', 'Legacy.vue'),
    '<template><table class="btn"><tr><td>旧页面</td></tr></table></template>\n',
  );
  fs.writeFileSync(
    path.join(dir, 'frontend', 'src', 'Clean.vue'),
    '<script setup lang="ts">\nimport { NButton } from \'naive-ui\';\n</script>\n<template><NButton>保存</NButton></template>\n',
  );
  git(dir, ['add', '.']);
  git(dir, ['commit', '--no-verify', '-q', '-m', 'base']);
  return dir;
}

function runScript(dir) {
  const result = spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '' };
}

test('集成：干净仓库与仅改注释的历史 legacy 文件通过；只在新增行出现违规时拦截', (t) => {
  if (!gitAvailable) return t.skip('git 不可用');
  const dir = makeRepo(t);
  let result = runScript(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /通过：扫描 0 个新增\/改动文件/);

  // 修改历史 legacy 文件的无关行：新增行是干净注释，不应因文件里原有的 <table class="btn"> 被拦
  fs.appendFileSync(path.join(dir, 'frontend', 'src', 'Legacy.vue'), '<!-- 仅新增一行注释 -->\n');
  result = runScript(dir);
  assert.equal(result.status, 0, result.stderr);

  // 同文件新增一行手写表格：只拦截新增行
  fs.appendFileSync(path.join(dir, 'frontend', 'src', 'Legacy.vue'), '<table><tr><td>又写一个</td></tr></table>\n');
  result = runScript(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /frontend\/src\/Legacy\.vue:3/);
  assert.match(result.stderr, /手写表格标签/);
  assert.doesNotMatch(result.stderr, /Legacy\.vue:1/);
});

test('集成：新增文件中的手写控件、硬编码样式、新增 CSS、naive-ui 违规导入都会被拦截', (t) => {
  if (!gitAvailable) return t.skip('git 不可用');
  const dir = makeRepo(t);
  const bad = path.join(dir, 'frontend', 'src', 'BadPage.vue');
  fs.writeFileSync(
    bad,
    [
      '<script setup lang="ts">',
      "import { NButton } from 'naive-ui/es/ui/NButton';",
      "app.component('NButton', NButton);",
      '</script>',
      '<template><div class="btn-group"><table><tr><td>手写</td></tr></table></div></template>',
      '<style scoped>',
      '.card { color: #fff; border-radius: 4px; box-shadow: 0 1px 2px #000; }',
      '</style>',
      '',
    ].join('\n'),
  );
  let result = runScript(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /BadPage\.vue:5/);
  assert.match(result.stderr, /手绘控件类名/);
  assert.match(result.stderr, /手写表格标签/);
  assert.match(result.stderr, /BadPage\.vue:7/);
  assert.match(result.stderr, /硬编码颜色/);
  assert.match(result.stderr, /BadPage\.vue:2/);
  assert.match(result.stderr, /naive-ui 非规范导入/);

  // 改成 naive-ui + 主题令牌后通过
  fs.writeFileSync(
    bad,
    [
      '<script setup lang="ts">',
      "import { NButton, NDataTable } from 'naive-ui';",
      '</script>',
      '<template><NDataTable :columns="[]" /><NButton type="primary">保存</NButton></template>',
      '<style scoped>',
      '.card { color: var(--t); border-radius: var(--radius); box-shadow: var(--shadow); padding: 12px; }',
      '</style>',
      '',
    ].join('\n'),
  );
  result = runScript(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /通过：扫描 1 个新增\/改动文件/);
});

test('集成：新增 CSS 文件被拦截；构建产物不误报；Web_UI 新文件同样受管', (t) => {
  if (!gitAvailable) return t.skip('git 不可用');
  const dir = makeRepo(t);

  fs.writeFileSync(path.join(dir, 'frontend', 'src', 'extra.css'), '.x { color: #fff; }\n');
  let result = runScript(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /frontend\/src\/extra\.css/);
  assert.match(result.stderr, /新增 CSS 文件/);
  fs.unlinkSync(path.join(dir, 'frontend', 'src', 'extra.css'));

  // 测试文件、构建产物中的旧式写法不拦截
  fs.mkdirSync(path.join(dir, 'Web_UI', 'console-assets'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'frontend', 'src', 'BadPage.test.ts'),
    "const html = '<table class=\"btn\"></table>';\n",
  );
  fs.writeFileSync(path.join(dir, 'Web_UI', 'console-assets', 'generated.css'), '.x { color: #fff; }\n');
  result = runScript(dir);
  assert.equal(result.status, 0, result.stderr);

  // Web_UI 下新增的手写控件文件会被拦截
  fs.writeFileSync(
    path.join(dir, 'Web_UI', 'pages', 'new-page.js'),
    "el.innerHTML = '<button class=\"modal\">x</button>';\n",
  );
  result = runScript(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Web_UI\/pages\/new-page\.js/);
  assert.match(result.stderr, /手绘控件类名/);
});

test('集成：多行样式声明只改值所在行也会被拦截；测试用 .vue 跳过手写标签但样式块照查', (t) => {
  if (!gitAvailable) return t.skip('git 不可用');
  const dir = makeRepo(t);
  const target = path.join(dir, 'frontend', 'src', 'Clean.vue');
  const original = fs.readFileSync(target, 'utf8');
  const withStyle = [
    original.trimEnd(),
    '<style scoped>',
    '.block {',
    '  box-shadow:',
    '    var(--shadow);',
    '}',
    '</style>',
    '',
  ].join('\n');
  fs.writeFileSync(target, withStyle);
  git(dir, ['add', '.']);
  git(dir, ['commit', '--no-verify', '-q', '-m', 'add multiline style']);

  // 只改多行声明的值行（起始行 box-shadow: 不变）
  fs.writeFileSync(target, withStyle.replace('    var(--shadow);', '    0 1px 2px #000;'));
  let result = runScript(dir);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /frontend\/src\/Clean\.vue:8/);
  assert.match(result.stderr, /硬编码颜色/);
  assert.doesNotMatch(result.stderr, /Clean\.vue:7/);
  fs.writeFileSync(target, withStyle);

  // .test.vue：模板里的手写表格/类名豁免，样式块里的硬编码仍拦截
  const testVue = path.join(dir, 'frontend', 'src', 'View.test.vue');
  const testVueClean = [
    '<template><table class="btn"><tr><td>fixture</td></tr></table></template>',
    '<style scoped>',
    '.x { color: var(--t); }',
    '</style>',
    '',
  ].join('\n');
  fs.writeFileSync(testVue, testVueClean);
  result = runScript(dir);
  assert.equal(result.status, 0, result.stderr);
  fs.writeFileSync(testVue, testVueClean.replace('</style>', '.y { color: #fff; }\n</style>'));
  result = runScript(dir);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /View\.test\.vue:4/);
  assert.match(result.stderr, /硬编码颜色/);
  assert.doesNotMatch(result.stderr, /手写表格标签/);
  fs.unlinkSync(testVue);

  result = runScript(dir);
  assert.equal(result.status, 0, result.stderr);
});

test('集成：非 git 目录执行返回 2 并输出中文错误', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-ui-kit-nogit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const result = runScript(dir);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /\[check_ui_kit\] 执行失败/);
});
