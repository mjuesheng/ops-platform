#!/usr/bin/env node
'use strict';

/**
 * 前端产物指纹校验（阶段 0.6）
 *
 * 解决什么问题：
 *   Web_UI/console-assets/console.js 是 frontend/src 的构建产物，827 KB，直接入库。
 *   构建靠人手工跑，没有任何东西能发现下面两种致命状态：
 *     A. 源码改了，产物没重建  → 线上还是旧行为（改完没生效）
 *     B. 产物被替换了，但没人知道是哪个源码版本  → 无法追溯，覆盖即失忆
 *   CLAUDE.md 记录的 2026-11-26 事故（ACG 升级页"链接下载"入口消失）就是这一类。
 *
 * 做法：产物旁边存一份清单，记录
 *   - 每个产物文件的 sha256
 *   - 生成它的源码树（frontend/src + package.json + vite.config.mjs）的 sha256
 * 以后每次提交前比对：
 *   - 产物哈希对不上        → 产物被改过但清单没更新
 *   - 源码树哈希对不上      → 源码改了却忘记重建产物
 *
 * 用法：
 *   node scripts/check_console_assets.js --write   # 重建产物后，重新盖章
 *   node scripts/check_console_assets.js           # 校验（默认），不一致退出码 1
 *
 * 清单文件放在 console-assets 目录【外面】，因为 vite 的 emptyOutDir 会清空该目录。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(REPO_ROOT, 'Web_UI', 'console-assets');
const SOURCE_DIR = path.join(REPO_ROOT, 'frontend', 'src');
const SOURCE_EXTRA = [
  path.join(REPO_ROOT, 'frontend', 'package.json'),
  path.join(REPO_ROOT, 'frontend', 'vite.config.mjs'),
];
const MANIFEST_PATH = path.join(REPO_ROOT, 'Web_UI', 'console-assets.manifest.json');

const shouldWrite = process.argv.includes('--write');

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

const TEXT_HASH_EXT_RE = /\.(?:js|mjs|cjs|ts|tsx|jsx|vue|css|scss|less|html|htm|json|md|txt|ya?ml|svg)$/i;

/** 文本按 LF 统一后再哈希，避免 Windows/Linux 检出换行差异导致指纹漂移 */
function contentBytesForHash(filePath) {
  const raw = fs.readFileSync(filePath);
  if (!TEXT_HASH_EXT_RE.test(filePath)) return raw;
  const normalized = Buffer.allocUnsafe(raw.length);
  let n = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 0x0d && raw[i + 1] === 0x0a) continue;
    normalized[n++] = raw[i];
  }
  return normalized.subarray(0, n);
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

/**
 * 测试文件不参与源码树指纹。
 *
 * 原因：产物只由非测试源码决定。把 *.test.ts 算进去的话，
 * 改一个测试就会要求重建生产产物 —— 没人会为改测试重建产物，
 * 于是护栏长期是红的，久了就被无视（日志里加 `|| true` 或干脆不看）。
 * 护栏要红得有意义，就不能因为无关改动乱报警。
 */
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;

function walkSource(dir, out = []) {
  return walk(dir, out).filter((f) => !TEST_FILE_RE.test(f));
}

/** 源码树指纹：路径排序后逐个 hash(路径 + 内容)，避免依赖 mtime */
function sourceTreeFingerprint() {
  const files = [...walkSource(SOURCE_DIR), ...SOURCE_EXTRA.filter((f) => fs.existsSync(f))]
    .map((f) => path.relative(REPO_ROOT, f).split(path.sep).join('/'))
    .sort();
  const hash = crypto.createHash('sha256');
  for (const rel of files) {
    hash.update(rel);
    hash.update('\0');
    hash.update(sha256(contentBytesForHash(path.join(REPO_ROOT, rel))));
    hash.update('\n');
  }
  return { treeHash: hash.digest('hex'), fileCount: files.length };
}

/**
 * 产物的构建时间：取 console.js 的 mtime。
 * 用它判断"产物是不是在源码改完之后重建的" —— 只比哈希抓不到"没重建就盖章"。
 */
function artifactBuiltAt() {
  const main = path.join(ASSETS_DIR, 'console.js');
  if (!fs.existsSync(main)) return null;
  return fs.statSync(main).mtime.toISOString();
}

/** 源码树里最新的修改时间 */
function newestSourceMtime() {
  const files = [...walkSource(SOURCE_DIR), ...SOURCE_EXTRA.filter((f) => fs.existsSync(f))];
  let newest = 0;
  for (const f of files) {
    const t = fs.statSync(f).mtimeMs;
    if (t > newest) newest = t;
  }
  return newest;
}

function artifactHashes() {
  const result = {};
  for (const file of walk(ASSETS_DIR).sort()) {
    result[path.relative(ASSETS_DIR, file).split(path.sep).join('/')] = sha256(contentBytesForHash(file));
  }
  return result;
}

function build() {
  if (!fs.existsSync(ASSETS_DIR)) {
    console.error(`找不到产物目录 ${ASSETS_DIR}`);
    process.exit(1);
  }
  const { treeHash, fileCount } = sourceTreeFingerprint();
  const files = artifactHashes();
  const manifest = {
    $comment: '由 scripts/check_console_assets.js --write 生成。重建 Web_UI/console-assets 后必须重新盖章。',
    generated_at: new Date().toISOString(),
    artifact_built_at: artifactBuiltAt(),
    source: { path: 'frontend/src', file_count: fileCount, tree_sha256: treeHash },
    files,
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`已生成 ${path.relative(REPO_ROOT, MANIFEST_PATH)}`);
  console.log(`  源码树：${fileCount} 个文件，tree_sha256=${treeHash.slice(0, 16)}…`);
  console.log(`  产物：${Object.keys(files).length} 个文件`);
  for (const [name, hash] of Object.entries(files)) {
    console.log(`    ${name}  ${hash.slice(0, 16)}…`);
  }
}

function check() {
  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`[fail] 缺少 ${path.relative(REPO_ROOT, MANIFEST_PATH)}`);
    console.error('       首次接入请先运行：node scripts/check_console_assets.js --write');
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const problems = [];

  // 1. 源码是否变了却没重建
  const { treeHash } = sourceTreeFingerprint();
  if (manifest.source?.tree_sha256 !== treeHash) {
    problems.push(
      'frontend/src 已改动，但 Web_UI/console-assets 没有重新构建。\n' +
      '       若是正常的源码改动 → cd frontend && npm run build，再 node scripts/check_console_assets.js --write\n' +
      '       若是误改产物或只想改文档 → 请还原源码改动'
    );
  }

  // 2. 产物是不是在源码改完之后重建的
  //    只比哈希抓不到这个漏洞：改了源码但没重建，直接 --write 也能把清单刷成新指纹，
  //    两边看起来"一致"，产物其实还是旧的。用 mtime 卡住。
  const builtAt = artifactBuiltAt();
  const newestSrc = newestSourceMtime();
  if (builtAt && newestSrc) {
    const builtMs = new Date(builtAt).getTime();
    if (builtMs < newestSrc) {
      const fmt = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
      problems.push(
        `产物比源码旧：产物构建于 ${fmt(builtMs)}，源码最新改动 ${fmt(newestSrc)}。\n`
        + '       必须真正重建（cd frontend && npm run build），只跑 --write 不算重建',
      );
    }
  } else if (newestSrc && !builtAt) {
    problems.push('找不到产物文件 console.js，无法判断是否重建过');
  }

  // 3. 产物文件本身是否被替换
  const actual = artifactHashes();
  const expected = manifest.files || {};
  for (const name of Object.keys(expected)) {
    if (!(name in actual)) problems.push(`产物文件缺失：${name}（清单里有，磁盘上没有）`);
    else if (actual[name] !== expected[name]) problems.push(`产物文件被改动：${name}（sha256 与清单不一致）`);
  }
  for (const name of Object.keys(actual)) {
    if (!(name in expected)) problems.push(`出现了清单里没有的产物文件：${name}`);
  }

  if (problems.length) {
    console.error('[fail] 前端产物与清单不一致：');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log('[ok] 前端产物与源码树一致');
}

if (require.main === module) {
  if (shouldWrite) build();
  else check();
}

module.exports = { contentBytesForHash, sourceTreeFingerprint, artifactHashes };
