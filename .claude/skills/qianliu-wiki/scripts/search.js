'use strict';

/**
 * 千流知识库 - 搜索页面
 * 用法: node search.js <关键词> [空间键] [限制数量]
 * 示例: node search.js 肖帅 KnowledgeBase 10
 */

const { searchPages, getPageUrl } = require('./confluence_api');

async function main() {
  const args = process.argv.slice(2);
  if (args.length < 1) {
    console.log('用法: node search.js <关键词> [空间键] [限制数量]');
    console.log('示例: node search.js 肖帅 KnowledgeBase 10');
    process.exit(1);
  }

  const query    = args[0];
  const spaceKey = args[1] || undefined;
  const limit    = args[2] ? parseInt(args[2], 10) : 25;

  const results = await searchPages(query, spaceKey, limit);
  const pages   = results.filter((r) => {
    const type = r.type || r.content?.type;
    return type === 'page';
  });

  if (pages.length === 0) {
    console.log('未找到匹配的页面');
    return;
  }

  console.log(`找到 ${pages.length} 个结果:\n`);
  for (const r of pages) {
    const id      = r.id || r.content?.id;
    const title   = r.title || r.content?.title;
    const url     = getPageUrl(id);
    const excerpt = (r.excerpt || '').replace(/@@@[^@]+@@@/g, '').slice(0, 100).trim();
    console.log(`ID: ${id}`);
    console.log(`标题: ${title}`);
    console.log(`链接: ${url}`);
    if (excerpt) console.log(`摘要: ${excerpt}...`);
    console.log();
  }
}

main().catch((e) => {
  console.error(`搜索失败: ${e.message}`);
  process.exit(1);
});
