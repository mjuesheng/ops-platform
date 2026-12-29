#!/usr/bin/env node
'use strict';

/**
 * 静态资源版本号盖章（阶段 0.5）
 *
 * 解决什么问题：
 *   Web_UI/app.html 里引了 35 个 <script src> 和 8 个 <link rel=stylesheet>，
 *   版本号全靠人手工写（20260802b / 20261124-tabs1 / 20261202105844 …共十几种格式），
 *   其中还有 10 个压根没写 ?v=。于是改完前端用户刷新看不到新代码，
 *   服务端的 Cache-Control: no-store 只救 app.html 本身，救不了它引的资源。
 *
 * 本脚本把 ?v= 统一改成"文件内容 sha256 的前 10 位"：
 *   内容没变 → 版本号不变（缓存继续生效）
 *   内容一变 → 版本号自动变（缓存必然失效）
 *
 * 用法：
 *   node scripts/stamp_asset_versions.js            # 只预览，不写文件
 *   node scripts/stamp_asset_versions.js --write    # 实际改写 app.html
 *   node scripts/stamp_asset_versions.js --check    # CI 用：存在差异则退出码 1
 *
 * 不在覆盖范围的：
 *   console-assets/console2.css —— 由 vite 产物内联注入，app.html 里没有它的标签，
 *   这里改不到。它的缓存问题请看 scripts/check_console_assets.js。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_UI = path.join(REPO_ROOT, 'Web_UI');
const APP_HTML = path.join(WEB_UI, 'app.html');
const VERSION_LENGTH = 10;

const args = new Set(process.argv.slice(2));
const mode = args.has('--write') ? 'write' : args.has('--check') ? 'check' : 'preview';

/** 计算文件内容指纹；统一按 LF 计算，避免 Windows/Linux 检出换行差异导致版本号漂移 */
function fileFingerprint(absPath) {
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) return null;
  const raw = fs.readFileSync(absPath);
  const normalized = Buffer.allocUnsafe(raw.length);
  let n = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === 0x0d && raw[i + 1] === 0x0a) continue;
    normalized[n++] = raw[i];
  }
  return crypto.createHash('sha256').update(normalized.subarray(0, n)).digest('hex').slice(0, VERSION_LENGTH);
}

/** 从标签里取出 (属性名, 原始 URL) */
function extractRefs(html) {
  const refs = [];
  for (const m of html.matchAll(/<script\b[^>]*>/g)) {
    const src = m[0].match(/\bsrc="([^"]+)"/);
    if (src) refs.push({ attr: 'src', url: src[1] });
  }
  for (const m of html.matchAll(/<link\b[^>]*>/g)) {
    if (!/\brel="stylesheet"/.test(m[0])) continue;
    const href = m[0].match(/\bhref="([^"]+)"/);
    if (href) refs.push({ attr: 'href', url: href[1] });
  }
  return refs;
}

function main() {
  if (!fs.existsSync(APP_HTML)) {
    console.error(`找不到 ${APP_HTML}`);
    process.exit(1);
  }
  const html = fs.readFileSync(APP_HTML, 'utf8');
  const refs = extractRefs(html);

  const changes = [];
  const skipped = [];

  for (const ref of refs) {
    const { attr, url } = ref;
    const [barePath, query = ''] = url.split('?');
    // 只处理 Web_UI 下的相对路径；外链、绝对路径一律跳过
    if (/^[a-z]+:\/\//i.test(barePath) || barePath.startsWith('/')) {
      skipped.push({ url, why: '外部或绝对路径' });
      continue;
    }
    const fingerprint = fileFingerprint(path.join(WEB_UI, barePath));
    if (!fingerprint) {
      skipped.push({ url, why: '文件不存在' });
      continue;
    }
    const nextUrl = `${barePath}?v=${fingerprint}`;
    if (nextUrl !== url) {
      changes.push({ attr, from: url, to: nextUrl, hadVersion: query.includes('v=') });
    }
  }

  const missingVersion = changes.filter((c) => !c.hadVersion).length;
  console.log(`扫描到 ${refs.length} 个资源引用（script+stylesheet）`);
  console.log(`需要更新版本号：${changes.length} 个，其中原本没有 ?v= 的 ${missingVersion} 个`);
  if (skipped.length) {
    console.log(`跳过 ${skipped.length} 个：`);
    for (const s of skipped) console.log(`  - ${s.url}（${s.why}）`);
  }
  if (changes.length) {
    console.log('');
    for (const c of changes) {
      console.log(`  ${c.hadVersion ? '改' : '补'} ${c.attr}  ${c.from}`);
      console.log(`      ->  ${c.to}`);
    }
  }

  if (mode === 'preview') {
    console.log('\n（预览模式，未写入。加 --write 生效，加 --check 用于 CI）');
    return;
  }

  if (mode === 'check') {
    if (changes.length) {
      console.error('\n[check] app.html 的静态资源版本号与文件内容不一致，请运行 node scripts/stamp_asset_versions.js --write');
      process.exit(1);
    }
    console.log('\n[check] 版本号全部与文件内容一致');
    return;
  }

  if (!changes.length) {
    console.log('\n无需写入');
    return;
  }
  let output = html;
  for (const c of changes) {
    // 精确替换 `${attr}="旧URL"`，避免误伤同名子串
    const from = `${c.attr}="${c.from}"`;
    const to = `${c.attr}="${c.to}"`;
    if (!output.includes(from)) {
      console.error(`[warn] 没在 app.html 里找到 ${from}，跳过`);
      continue;
    }
    output = output.split(from).join(to);
  }
  fs.writeFileSync(APP_HTML, output);
  console.log(`\n已写入 ${path.relative(REPO_ROOT, APP_HTML)}（${changes.length} 处）`);
}

if (require.main === module) main();

module.exports = { fileFingerprint };
