#!/usr/bin/env node
'use strict';
/**
 * 添加 TD 评论
 * 用法：node comment.js <缺陷内部ID> "<评论内容>"
 * 示例：node comment.js 12345 "已确认，正在修复中"
 */

const api = require('./td_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error('用法: node comment.js <缺陷内部ID> "<评论内容>"');
    process.exit(1);
  }

  const defectId = args[0];
  const content  = args[1];

  const result = await api.addComment(defectId, content);
  console.log(JSON.stringify(result, null, 2));
  console.error(`评论添加成功，缺陷ID: ${defectId}`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
