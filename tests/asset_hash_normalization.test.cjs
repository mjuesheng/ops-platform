'use strict';

/**
 * 资源指纹脚本的换行归一化回归测试。
 * 保证同一份文本在 LF/CRLF 检出下算出相同 hash，避免本地与 Linux 构建指纹漂移。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { fileFingerprint } = require('../scripts/stamp_asset_versions');
const { contentBytesForHash } = require('../scripts/check_console_assets');

test('stamp 文件指纹统一按 LF 计算，CRLF 与 LF 结果一致', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-hash-'));
  try {
    const lf = path.join(dir, 'a.js');
    const crlf = path.join(dir, 'b.js');
    const body = 'const a = 1;\nconsole.log(a);\n';
    fs.writeFileSync(lf, body, 'utf8');
    fs.writeFileSync(crlf, body.replace(/\n/g, '\r\n'), 'utf8');
    const expected = crypto.createHash('sha256').update(body).digest('hex').slice(0, 10);
    assert.equal(fileFingerprint(lf), expected);
    assert.equal(fileFingerprint(crlf), expected);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('产物与源码哈希统一文本换行，非文本文件保持原始字节', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asset-hash-'));
  try {
    const lf = path.join(dir, 'a.ts');
    const crlf = path.join(dir, 'b.ts');
    const body = 'export const x = 1;\n';
    fs.writeFileSync(lf, body, 'utf8');
    fs.writeFileSync(crlf, body.replace(/\n/g, '\r\n'), 'utf8');
    assert.deepEqual(contentBytesForHash(lf), Buffer.from(body, 'utf8'));
    assert.deepEqual(contentBytesForHash(crlf), Buffer.from(body, 'utf8'));
    const bin = path.join(dir, 'a.png');
    const raw = Buffer.from([0x89, 0x50, 0x0d, 0x0a, 0x1a, 0x0a]);
    fs.writeFileSync(bin, raw);
    assert.deepEqual(contentBytesForHash(bin), raw);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('控制台产物保持单包，不再拆分异步页面 chunk', () => {
  const root = path.resolve(__dirname, '..');
  const assetsDir = path.join(root, 'Web_UI', 'console-assets');
  const files = fs.readdirSync(assetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(files, ['.build-meta.json', 'console.css', 'console.js']);
  assert.equal(fs.existsSync(path.join(assetsDir, 'assets')), false);
  const config = fs.readFileSync(path.join(root, 'frontend', 'vite.config.mjs'), 'utf8');
  assert.match(config, /inlineDynamicImports:\s*true/);
});
