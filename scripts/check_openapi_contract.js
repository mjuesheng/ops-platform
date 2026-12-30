#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const specPath = path.join(root, 'docs', 'api', 'openapi.json');
const scanRoots = [path.join(root, 'Service', 'api_server'), path.join(root, 'Service', 'dfx_platform')];

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.name.endsWith('.js')) files.push(full);
  }
  return files;
}

function routeCandidates(pathname) {
  const expressPath = pathname.replace(/\{([^}]+)\}/g, ':$1');
  return [pathname, expressPath];
}

function main() {
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const code = scanRoots.flatMap((dir) => walk(dir)).map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  const errors = [];
  for (const [pathname, methods] of Object.entries(spec.paths || {})) {
    for (const method of Object.keys(methods)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      const found = routeCandidates(pathname).some((candidate) =>
        new RegExp(`(?:router|app)\\.${method}\\(\\s*['"]${candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`).test(code)
      );
      if (!found) errors.push(`${method.toUpperCase()} ${pathname} 未在服务端路由中找到`);
    }
  }
  if (errors.length) {
    for (const error of errors) console.error(`[fail] ${error}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[ok] OpenAPI 核心契约有效，共检查 ${Object.keys(spec.paths || {}).length} 个路径`);
}

main();
