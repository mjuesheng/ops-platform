#!/usr/bin/env node
'use strict';
/**
 * 列出 TD 系统中的产品/项目
 * 用法：node projects.js [关键词]
 * 示例：node projects.js
 *       node projects.js 千流
 *       node projects.js IPD
 */

const api = require('./td_api');

async function main() {
  const args = process.argv.slice(2);
  const keyword = args[0] || null;

  const projects = await api.listProjects(keyword);

  if (projects.length === 0) {
    console.log(JSON.stringify({ total: 0, message: keyword ? `未找到匹配"${keyword}"的项目` : '暂无项目' }));
    return;
  }

  console.log(JSON.stringify({
    total: projects.length,
    items: projects,
  }, null, 2));
}

main().catch(e => { console.error(e.message); process.exit(1); });
