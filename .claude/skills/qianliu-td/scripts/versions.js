#!/usr/bin/env node
'use strict';
/**
 * 列出 TD 系统中指定产品下的版本（td_v2_version）
 * 用法：node versions.js <productId> [关键词]
 * 示例：node versions.js 10002
 *       node versions.js 10002 AI
 */

const api = require('./td_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 0 || !/^\d+$/.test(args[0])) {
    console.error('用法: node versions.js <productId> [关键词]');
    console.error('示例: node versions.js 10002');
    console.error('      node versions.js 10002 AI');
    process.exit(1);
  }

  const productId = Number(args[0]);
  const keyword = args[1] || null;

  const versions = await api.listVersions(productId, keyword);

  if (versions.length === 0) {
    console.log(JSON.stringify({ total: 0, message: keyword ? `未找到匹配"${keyword}"的版本` : `产品${productId}下暂无版本数据` }));
    return;
  }

  console.log(JSON.stringify({
    total: versions.length,
    product_id: productId,
    items: versions,
  }, null, 2));
}

main().catch(e => { console.error(e.message); process.exit(1); });
