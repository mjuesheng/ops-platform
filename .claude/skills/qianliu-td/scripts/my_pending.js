#!/usr/bin/env node
'use strict';
/**
 * 查询个人待处理缺陷（assigner=当前用户，is_end=否）
 * 用法：node my_pending.js [pageSize] [pageNo]
 * 示例：node my_pending.js
 *       node my_pending.js 20
 *       node my_pending.js 20 2
 */

const api = require('./td_api');

async function main() {
  const args = process.argv.slice(2);
  const pageSize = args[0] ? Number(args[0]) : 10;
  const pageNo   = args[1] ? Number(args[1]) : 1;

  const result = await api.listMyPending({ pageSize, pageNo });
  const list   = result.rows || [];
  const total  = result.total || list.length;

  const output = {
    total,
    page_no:   pageNo,
    page_size: pageSize,
    items: list.map(api.formatDefect),
  };
  console.log(JSON.stringify(output, null, 2));
}

main().catch(e => { console.error(e.message); process.exit(1); });
