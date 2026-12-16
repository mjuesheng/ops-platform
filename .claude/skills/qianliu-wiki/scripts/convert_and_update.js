'use strict';

/**
 * 将 Markdown 文件上传到 Confluence
 * 默认使用 markdown macro 方式（推荐），也可回退到 XHTML 转换
 *
 * 用法:
 *   node convert_and_update.js <markdown文件路径> <页面ID>              # 默认 markdown macro
 *   node convert_and_update.js <markdown文件路径> <页面ID> --xhtml      # 回退到 XHTML 转换
 *   node convert_and_update.js <markdown文件路径> <页面ID> --wiki       # 使用 wiki representation
 *
 * 示例: node convert_and_update.js ./API_DOCUMENT.md 252192514
 */

const fs   = require('fs');
const path = require('path');
const {
  updatePageWithMarkdown,
  updatePageWithWiki,
  updatePage,
  getPage,
  getPageUrl,
  markdownToWikiMarkup,
} = require('./confluence_api');

// ── Markdown → Confluence XHTML (fallback, 简易转换) ──────────
function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function markdownToXhtml(md) {
  const lines  = md.split('\n');
  const result = [];
  let inCodeBlock  = false;
  let codeLang     = '';
  let codeContent  = [];
  let inTable      = false;
  let tableRows    = [];

  function flushTable() {
    if (inTable) {
      result.push('<table><tbody>' + tableRows.join('') + '</tbody></table>');
      tableRows = [];
      inTable   = false;
    }
  }

  for (const line of lines) {
    if (line.trimStart().startsWith('```')) {
      if (inCodeBlock) {
        const body = `<![CDATA[${codeContent.join('\n')}]]>`;
        result.push(
          `<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">${codeLang || 'text'}</ac:parameter>` +
          `<ac:plain-text-body>${body}</ac:plain-text-body></ac:structured-macro>`
        );
        codeContent  = [];
        codeLang     = '';
        inCodeBlock  = false;
      } else {
        codeLang    = line.trim().slice(3).trim();
        inCodeBlock = true;
      }
      continue;
    }
    if (inCodeBlock) { codeContent.push(line); continue; }

    const h4 = line.match(/^#### (.+)/);
    const h3 = line.match(/^### (.+)/);
    const h2 = line.match(/^## (.+)/);
    const h1 = line.match(/^# (.+)/);
    if (h4) { flushTable(); result.push(`<h4>${escapeHtml(h4[1].trim())}</h4>`); continue; }
    if (h3) { flushTable(); result.push(`<h3>${escapeHtml(h3[1].trim())}</h3>`); continue; }
    if (h2) { flushTable(); result.push(`<h2>${escapeHtml(h2[1].trim())}</h2>`); continue; }
    if (h1) { flushTable(); result.push(`<h1>${escapeHtml(h1[1].trim())}</h1>`); continue; }

    if (line.trim() === '---') { flushTable(); result.push('<hr />'); continue; }

    if (line.includes('|') && line.trim()) {
      if (/^\s*\|?\s*:?-+:?\|/.test(line)) continue;
      let cells = line.split('|').map((c) => c.trim());
      if (line.startsWith('|')) cells = cells.slice(1);
      if (line.endsWith('|'))   cells = cells.slice(0, -1);
      if (cells.length > 0) {
        const isHeader = tableRows.length === 0;
        const tag = isHeader ? 'th' : 'td';
        const row = '<tr>' + cells.map((c) => `<${tag}>${escapeHtml(c.replace(/\*\*/g, ''))}</${tag}>`).join('') + '</tr>';
        if (!inTable) inTable = true;
        tableRows.push(row);
      }
      continue;
    }

    flushTable();

    if (/^[\s]*[-*] /.test(line)) {
      const text = line.replace(/^[\s]*[-*] /, '');
      result.push(`<ul><li>${escapeHtml(text)}</li></ul>`);
      continue;
    }

    if (line.trim() === '') { result.push('<p />'); continue; }

    const processed = escapeHtml(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    result.push(`<p>${processed}</p>`);
  }

  flushTable();
  return result.join('');
}

// ── 主流程 ───────────────────────────────────────────────────
async function updatePageFromMarkdown(mdFilePath, pageId, mode) {
  console.log(`读取文件: ${mdFilePath}`);
  const mdContent = fs.readFileSync(mdFilePath, 'utf8');
  console.log(`文件大小: ${mdContent.length} 字符`);
  console.log(`写入模式: ${mode}`);

  console.log(`获取页面信息: ${pageId}`);
  const current = await getPage(pageId, 'version');
  console.log(`页面标题: ${current.title}`);
  console.log(`当前版本: ${current.version.number}`);

  let result;
  if (mode === 'wiki') {
    console.log('转换 Markdown → Wiki Markup...');
    const wikiMarkup = markdownToWikiMarkup(mdContent);
    console.log(`Wiki Markup 大小: ${wikiMarkup.length} 字符`);
    console.log('更新页面 (wiki representation)...');
    result = await updatePageWithWiki(pageId, wikiMarkup);
  } else if (mode === 'xhtml') {
    console.log('转换 Markdown → XHTML...');
    const xhtml = markdownToXhtml(mdContent);
    console.log(`XHTML 大小: ${xhtml.length} 字符`);
    console.log('更新页面 (storage representation)...');
    result = await updatePage(pageId, xhtml);
  } else {
    // 默认: markdown macro
    console.log('更新页面 (markdown macro)...');
    result = await updatePageWithMarkdown(pageId, mdContent);
  }

  console.log(`\n[OK] 更新成功！新版本: ${result.version.number}`);
  console.log(`页面链接: ${getPageUrl(pageId)}`);
  return result;
}

// ── CLI 入口 ─────────────────────────────────────────────────
const args = process.argv.slice(2);
if (args.length < 2) {
  console.log('用法: node convert_and_update.js <markdown文件路径> <页面ID> [--xhtml|--wiki]');
  console.log('');
  console.log('写入模式 (默认 markdown macro):');
  console.log('  (默认)    markdown macro — 推荐，直接写 Markdown，Confluence 原生渲染');
  console.log('  --xhtml   手动转 XHTML — 兼容旧模式，转换器较简陋');
  console.log('  --wiki    Wiki Markup — Confluence 自动转 XHTML，需学习 Wiki 语法');
  console.log('');
  console.log('示例: node convert_and_update.js ./API_DOCUMENT.md 252192514');
  process.exit(1);
}

const mdFilePath = args[0];
const pageId     = args[1];
const mode       = args.includes('--wiki') ? 'wiki' : args.includes('--xhtml') ? 'xhtml' : 'markdown';

updatePageFromMarkdown(path.resolve(mdFilePath), pageId, mode).catch((e) => {
  console.error(`失败: ${e.message}`);
  process.exit(1);
});

module.exports = { markdownToXhtml, updatePageFromMarkdown };
