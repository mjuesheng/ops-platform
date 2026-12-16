#!/usr/bin/env node
'use strict';
/**
 * 查询 TD 缺陷详情
 * 用法：node get.js <TD key>
 *       node get.js --id <内部ID>
 * 示例：node get.js 2025112000393
 *       node get.js --id 12345
 */

const api = require('./td_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('用法: node get.js <TD key>');
    console.error('      node get.js --id <内部ID>');
    process.exit(1);
  }

  let raw;
  if (args[0] === '--id') {
    const id = args[1];
    if (!id) { console.error('缺少内部ID参数'); process.exit(1); }
    raw = await api.getById(id);
  } else {
    const key = args[0].replace(/^TD/i, '');  // 支持 TD2025... 或 2025...
    raw = await api.getByKey(key);
  }

  const defect = api.formatDefect(raw);
  console.log(JSON.stringify(defect, null, 2));
}

main().catch(e => { console.error(e.message); process.exit(1); });
