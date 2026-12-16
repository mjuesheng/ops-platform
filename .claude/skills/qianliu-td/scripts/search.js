#!/usr/bin/env node
'use strict';
/**
 * 搜索 TD 缺陷
 * 用法：node search.js <关键词> [productId] [pageSize]
 * 示例：node search.js "登录失败"
 *       node search.js "内存泄漏" 123 20
 */

const api = require('./td_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('用法: node search.js <关键词> [productId] [pageSize]');
    process.exit(1);
  }

  const keyword   = args[0];
  const productId = args[1] ? Number(args[1]) : undefined;
  const pageSize  = args[2] ? Number(args[2]) : 10;

  const result = await api.search(keyword, { productId, pageSize });

  // result 现在是 { rows, total } 结构
  const list = result.rows || (Array.isArray(result) ? result : []);
  const total = result.total || list.length;

  const output = {
    total,
    items: list.map(api.formatDefect),
  };
  console.log(JSON.stringify(output, null, 2));
}

main().catch(e => { console.error(e.message); process.exit(1); });
