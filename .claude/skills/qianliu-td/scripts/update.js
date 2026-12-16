#!/usr/bin/env node
'use strict';
/**
 * 更新 TD 缺陷字段
 * 用法：node update.js <缺陷内部ID> '<JSON字段对象>'
 * 示例：node update.js 12345 '{"summary":"修复后的标题"}'
 *       node update.js 12345 '{"desc":"<p>已修复</p>","summary":"新标题"}'
 */

const api = require('./td_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.error('用法: node update.js <缺陷内部ID> \'{"field":"value"}\'');
    process.exit(1);
  }

  const defectId = args[0];
  let fields;
  try {
    fields = JSON.parse(args[1]);
  } catch (e) {
    console.error(`字段JSON解析失败: ${e.message}`);
    process.exit(1);
  }

  const result = await api.updateDefect(defectId, fields);
  const defect = api.formatDefect(result);
  console.log(JSON.stringify(defect, null, 2));
  console.error(`更新成功，缺陷ID: ${defectId}`);
}

main().catch(e => { console.error(e.message); process.exit(1); });
