'use strict';

/**
 * 千流知识库 - 获取页面内容
 * 用法: node get.js <页面ID>
 * 示例: node get.js 252191091
 */

const { getPage, getPageUrl } = require('./confluence_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node get.js <页面ID>');
    console.log('示例: node get.js 252191091');
    process.exit(1);
  }

  const pageId = args[0];
  const page   = await getPage(pageId);

  console.log(`页面ID: ${page.id}`);
  console.log(`标题: ${page.title}`);
  console.log(`版本: ${page.version.number}`);
  console.log(`链接: ${getPageUrl(pageId)}`);
  console.log('\n内容:');
  console.log('-'.repeat(50));
  const content = page.body?.storage?.value || '';
  console.log(content);
}

main().catch((e) => {
  console.error(`获取失败: ${e.message}`);
  process.exit(1);
});
