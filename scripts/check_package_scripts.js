#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const errors = [];

for (const [name, command] of Object.entries(packageJson.scripts || {})) {
  const matches = String(command).matchAll(/(?:^|&&|;)\s*(?:node|nodejs)\s+([^\s]+)/g);
  for (const match of matches) {
    const target = match[1].replace(/^['"]|['"]$/g, '');
    if (target.startsWith('-') || target.includes('*')) continue;
    const file = path.resolve(root, target);
    if (!fs.existsSync(file)) errors.push(`${name} 引用了不存在的 Node 脚本 ${target}`);
  }
}

if (errors.length) {
  for (const error of errors) console.error(`[fail] ${error}`);
  process.exitCode = 1;
} else {
  console.log('[ok] package.json 中的 Node 脚本引用均存在');
}
