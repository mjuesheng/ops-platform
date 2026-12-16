'use strict';

/**
 * 千流知识库 - 更新页面
 * 用法: node update.js <页面ID> <新内容> [新标题] [版本号]
 * 示例: node update.js 252191091 '<p>新内容</p>'
 * 示例: node update.js 252191091 '<p>新内容</p>' '新标题' 2
 * 注意: 不指定版本号时，自动获取当前版本并递增
 */

const { updatePage, getPageUrl } = require('./confluence_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 2) {
    console.log('用法: node update.js <页面ID> <新内容> [新标题] [版本号]');
    console.log("示例: node update.js 252191091 '<p>新内容</p>'");
    console.log("示例: node update.js 252191091 '<p>新内容</p>' '新标题' 2");
    console.log('注意: 不指定版本号时，自动获取当前版本并递增');
    process.exit(1);
  }

  const pageId  = args[0];
  const content = args[1];
  const title   = args[2] || undefined;
  const version = args[3] !== undefined ? parseInt(args[3], 10) : undefined;

  const result = await updatePage(pageId, content, title, version);
  console.log('更新成功!');
  console.log(`页面ID: ${result.id}`);
  console.log(`标题: ${result.title}`);
  console.log(`新版本: ${result.version.number}`);
  console.log(`链接: ${getPageUrl(pageId)}`);
}

main().catch((e) => {
  console.error(`更新失败: ${e.message}`);
  process.exit(1);
});
