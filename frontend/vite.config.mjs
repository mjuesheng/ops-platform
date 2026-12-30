import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const frontendRoot = fileURLToPath(new URL('.', import.meta.url));
const repoRoot = path.resolve(frontendRoot, '..');
const sourceExtensions = /\.(?:js|mjs|cjs|ts|tsx|jsx|vue|css|scss|less|html|htm|json|md|txt|ya?ml|svg)$/i;
const testFile = /\.(test|spec)\.[cm]?[jt]sx?$/;

function walk(dir, result = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') walk(full, result);
      continue;
    }
    result.push(full);
  }
  return result;
}

function sourceTreeHash() {
  const sourceFiles = [
    ...walk(path.join(frontendRoot, 'src')).filter((file) => !testFile.test(file)),
    path.join(frontendRoot, 'package.json'),
    path.join(frontendRoot, 'vite.config.mjs'),
  ].filter((file) => fs.existsSync(file));
  const hash = crypto.createHash('sha256');
  for (const file of sourceFiles.map((item) => path.relative(repoRoot, item).split(path.sep).join('/')).sort()) {
    const raw = fs.readFileSync(path.join(repoRoot, file));
    const content = sourceExtensions.test(file) ? raw.toString().replace(/\r\n/g, '\n') : raw;
    hash.update(file);
    hash.update('\0');
    hash.update(crypto.createHash('sha256').update(content).digest('hex'));
    hash.update('\n');
  }
  return hash.digest('hex');
}

function buildMetadataPlugin() {
  return {
    name: 'ops-console-build-metadata',
    closeBundle() {
      const outputDir = path.join(repoRoot, 'Web_UI', 'console-assets');
      fs.writeFileSync(path.join(outputDir, '.build-meta.json'), `${JSON.stringify({
        schema: 1,
        built_at: new Date().toISOString(),
        source_tree_sha256: sourceTreeHash(),
        source_path: 'frontend/src',
      }, null, 2)}\n`);
    },
  };
}

export default defineConfig({
  plugins: [vue(), buildMetadataPlugin()],
  base: './',
  build: {
    outDir: '../Web_UI/console-assets',
    emptyOutDir: true,
    rollupOptions: {
      input: fileURLToPath(new URL('./src/main.ts', import.meta.url)),
      output: {
        // 单产物控制台：异步页面 chunk 若单独加载无版本号 query 的 console.js，
        // 会被浏览器当成第二个 ES 模块执行入口并重新 mount，清空已挂载页面。
        inlineDynamicImports: true,
        entryFileNames: 'console.js',
        assetFileNames: (asset) =>
          asset.names.some((n) => n.endsWith('.css'))
            ? 'console.css'
            : '[name][extname]',
      },
    },
  },
});
