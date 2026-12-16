#!/usr/bin/env node
'use strict';

/**
 * 失败用例棘轮（阶段 0.3）
 *
 * 解决什么问题：
 *   接入阶段 0 时实测：134 个套件里 37 个失败，2955 个用例里 235 个失败。
 *   在这种情况下，"重构必须保持测试全绿"这句话是无法执行的 —— 一开始就是红的，
 *   谁也不知道自己是"没弄坏"还是"弄坏了但被淹没在既有的红里"。
 *
 *   所以把当前失败集固化成基线，之后每次都比对：
 *     出现基线里没有的失败 → 说明是你这次改坏的，立刻拦下
 *     基线里的失败消失了     → 说明你顺手修好了，更新基线记账
 *
 * 用法：
 *   node scripts/check_test_baseline.js --record   # 记录/更新基线（修好一批之后跑）
 *   node scripts/check_test_baseline.js            # 比对（默认），出现新失败退出码 1
 *
 * 基线文件：tests/baseline/jest-failures.txt（每行一个 "套件 ＞ 用例全名"）
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const JEST_BIN = path.join(REPO_ROOT, 'node_modules', 'jest', 'bin', 'jest.js');
const BASELINE_DIR = path.join(REPO_ROOT, 'tests', 'baseline');
const BASELINE_FILE = path.join(BASELINE_DIR, 'jest-failures.txt');

const record = process.argv.includes('--record');

function runJest() {
  const outFile = path.join(os.tmpdir(), `jest-baseline-${process.pid}.json`);
  if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
  const result = spawnSync(
    process.execPath,
    [JEST_BIN, '--no-coverage', '--json', `--outputFile=${outFile}`],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env },
      // jest 的失败详情非常大（实测 3.8 MB），默认 1 MB 缓冲区会把子进程杀掉（ENOBUFS），
      // 表现是"明明跑了却没有 JSON 结果"。这里放大到 128 MB。
      maxBuffer: 128 * 1024 * 1024,
    }
  );
  // 有用例失败时 jest 退出码非 0，这是预期情况，不能当错误处理
  if (!fs.existsSync(outFile)) {
    console.error('[error] jest 没有产出 JSON 结果');
    if (result.error) console.error(`spawn 错误：${result.error.message}`);
    console.error(result.stdout || '');
    console.error(result.stderr || '');
    process.exit(2);
  }
  const report = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  fs.unlinkSync(outFile);
  return report;
}

function collectFailures(report) {
  const failures = new Set();
  for (const suite of report.testResults || []) {
    const suiteRel = path.relative(REPO_ROOT, suite.name).split(path.sep).join('/');
    if (suite.status === 'failed' && !(suite.assertionResults || []).length) {
      // 整个套件加载失败（import 报错等），没有单条用例可记，单独标一行
      failures.add(`${suiteRel} ＞ (套件加载失败)`);
      continue;
    }
    for (const assertion of suite.assertionResults || []) {
      if (assertion.status === 'failed') {
        failures.add(`${suiteRel} ＞ ${assertion.fullName}`);
      }
    }
  }
  return [...failures].sort();
}

function readBaseline() {
  if (!fs.existsSync(BASELINE_FILE)) return null;
  return fs.readFileSync(BASELINE_FILE, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .sort();
}

function main() {
  console.log('正在运行 jest 收集失败集…（约 1 分钟）');
  const report = runJest();
  const current = collectFailures(report);
  const totals = report.numTotalTests
    ? `用例 ${report.numPassedTests}/${report.numTotalTests} 通过，套件失败 ${report.numFailedTestSuites}/${report.numTotalTestSuites}`
    : '';
  console.log(`本次：${current.length} 个失败用例${totals ? '（' + totals + '）' : ''}`);

  if (record) {
    fs.mkdirSync(BASELINE_DIR, { recursive: true });
    const header = [
      '# Jest 失败基线 —— 由 node scripts/check_test_baseline.js --record 生成',
      '# 每行 "套件 ＞ 用例全名"。只允许从这里删除（说明修好了），不允许悄悄新增。',
      `# 记录时间：${new Date().toISOString()}`,
      '',
    ].join('\n');
    fs.writeFileSync(BASELINE_FILE, header + current.join('\n') + '\n');
    console.log(`已写入 ${path.relative(REPO_ROOT, BASELINE_FILE)}（${current.length} 条）`);
    return;
  }

  const baseline = readBaseline();
  if (!baseline) {
    console.error(`[fail] 缺少基线文件 ${path.relative(REPO_ROOT, BASELINE_FILE)}`);
    console.error('       首次接入请运行：node scripts/check_test_baseline.js --record');
    process.exit(2);
  }

  const baselineSet = new Set(baseline);
  const currentSet = new Set(current);
  const added = current.filter((item) => !baselineSet.has(item));
  const fixed = baseline.filter((item) => !currentSet.has(item));

  if (fixed.length) {
    console.log(`\n修好了 ${fixed.length} 条（确认无误后跑 --record 更新基线）：`);
    for (const item of fixed.slice(0, 20)) console.log(`  - ${item}`);
    if (fixed.length > 20) console.log(`  …还有 ${fixed.length - 20} 条`);
  }

  if (added.length) {
    console.error(`\n[fail] 出现 ${added.length} 条基线里没有的新失败：`);
    for (const item of added) console.error(`  + ${item}`);
    console.error('\n这些是本轮改动引入的（或基线未覆盖的），请先修好再提交。');
    process.exit(1);
  }

  console.log(`\n[ok] 没有新增失败（基线 ${baseline.length} 条，本次 ${current.length} 条）`);
}

main();
