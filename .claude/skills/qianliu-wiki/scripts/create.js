'use strict';

/**
 * 千流知识库 - 创建页面
 * 用法: node create.js <标题> <内容> [空间键] [父页面ID]
 * 示例: node create.js '我的文档' '<p>内容</p>'
 * 示例: node create.js '子页面' '<p>内容</p>' KnowledgeBase 123456
 */

const { createPage, getPageUrl } = require('./confluence_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node create.js <标题> <内容> [空间键] [父页面ID]');
    console.log("示例: node create.js '我的文档' '<p>内容</p>'");
    console.log("示例: node create.js '子页面' '<p>内容</p>' KnowledgeBase 123456");
    process.exit(1);
  }

  const title    = args[0];
  const content  = args[1];
  const spaceKey = args[2] || undefined;
  const parentId = args[3] || undefined;

  const result = await createPage(title, content, spaceKey, parentId);
  const url    = getPageUrl(result.id);
  console.log('创建成功!');
  console.log(`页面ID: ${result.id}`);
  console.log(`标题: ${result.title}`);
  console.log(`链接: ${url}`);
}

main().catch((e) => {
  console.error(`创建失败: ${e.message}`);
  process.exit(1);
});
