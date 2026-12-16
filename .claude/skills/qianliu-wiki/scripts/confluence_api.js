'use strict';

/**
 * 千流知识库 (Confluence) API 客户端
 * 通过千流网关访问 Confluence REST API，不依赖 MCP
 * Token 从 ~/.qianliu/config.json 读取
 * 格式: {"qianliu-gateway":{"token":"<REDACTED>"}}
 */

const https = require('https');
const http  = require('http');
const fs    = require('fs');
const path  = require('path');
const os    = require('os');
const { URL } = require('url');

// ── 读取配置 ──────────────────────────────────────────────────
const configPath = path.join(os.homedir(), '.qianliu', 'config.json');
let _cfg;
try {
  _cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (e) {
  throw new Error(`无法读取配置文件 ${configPath}: ${e.message}`);
}

const TOKEN = _cfg?.['qianliu-gateway']?.token;
if (!TOKEN) throw new Error('配置文件中缺少 qianliu-gateway.token 字段');

const CONFLUENCE_URL = 'http://example.internal/wiki';
const DISPLAY_URL   = 'https://example.internal';
const API_BASE       = `${CONFLUENCE_URL}/rest/api`;

// ── HTTP 请求封装（含 500 自动重试） ────────────────────────────
const MAX_RETRIES = 2;
const RETRY_DELAY_MS = 1000;

function request(endpoint, method = 'GET', body = null) {
  return new Promise((resolve, reject) => {
    let attempt = 0;

    function doAttempt() {
      attempt++;
      const fullUrl = endpoint.startsWith('http') ? endpoint : `${API_BASE}/${endpoint}`;
      const parsed  = new URL(fullUrl);
      const isHttps = parsed.protocol === 'https:';
      const lib     = isHttps ? https : http;

      const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;

      // 网关通过 URL 查询参数认证
      let authPath = parsed.pathname + parsed.search;
      authPath += (authPath.includes('?') ? '&' : '?') + `token=${encodeURIComponent(TOKEN)}`;

      const options = {
        hostname: parsed.hostname,
        ...(parsed.port ? { port: Number(parsed.port) } : {}),
        path:     authPath,
        method,
        headers: {
          'Content-Type': 'application/json',
          Accept:         'application/json',
          ...(payload ? { 'Content-Length': payload.length } : {}),
        },
      };

      const req = lib.request(options, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode === 500 && attempt <= MAX_RETRIES) {
            setTimeout(doAttempt, RETRY_DELAY_MS);
            return;
          }
          if (res.statusCode >= 400) {
            return reject(new Error(`API Error (${res.statusCode}): ${text}`));
          }
          try {
            resolve(text ? JSON.parse(text) : {});
          } catch {
            resolve(text);
          }
        });
      });

      req.on('error', (e) => reject(new Error(`Network Error: ${e.message}`)));
      if (payload) req.write(payload);
      req.end();
    }

    doAttempt();
  });
}

// ── Content 格式化工具 ──────────────────────────────────────────

/**
 * 将 Markdown 内容包裹在 Confluence markdown macro 中
 * Confluence 原生支持 markdown macro 渲染，无需手动转 XHTML
 */
function wrapMarkdownMacro(md) {
  return `<ac:structured-macro ac:name="markdown"><ac:plain-text-body><![CDATA[${md}]]></ac:plain-text-body></ac:structured-macro>`;
}

/**
 * 将 Markdown 转为 Confluence Wiki Markup
 * 通过 wiki representation 写入，Confluence 自动转为 XHTML
 */
function markdownToWikiMarkup(md) {
  const lines = md.split('\n');
  const result = [];
  let inCodeBlock = false;
  let codeLang = '';
  let codeContent = [];

  function escapeWiki(text) {
    return text.replace(/([{}|@#~])/g, '\\$1');
  }

  for (const line of lines) {
    // 代码块
    if (line.trimStart().startsWith('```')) {
      if (inCodeBlock) {
        result.push(`{code:${codeLang || 'text'}}\n${codeContent.join('\n')}\n{code}`);
        codeContent = [];
        codeLang = '';
        inCodeBlock = false;
      } else {
        codeLang = line.trim().slice(3).trim();
        inCodeBlock = true;
      }
      continue;
    }
    if (inCodeBlock) { codeContent.push(line); continue; }

    // 标题: # → h1. , ## → h2. , etc.
    const heading = line.match(/^(#{1,6})\s+(.+)/);
    if (heading) {
      const level = heading[1].length;
      result.push(`h${level}. ${heading[2].trim()}`);
      continue;
    }

    // 分隔线
    if (line.trim() === '---') { result.push('----'); continue; }

    // 表格 (markdown → wiki markup)
    if (line.includes('|') && line.trim()) {
      if (/^\s*\|?\s*:?-+:?\|/.test(line)) continue; // 分隔行跳过
      let cells = line.split('|').map(c => c.trim());
      if (line.startsWith('|')) cells = cells.slice(1);
      if (line.endsWith('|')) cells = cells.slice(0, -1);
      if (cells.length > 0) {
        const isFirstRow = !result.some(r => r.startsWith('|'));
        const row = cells.map(c => isFirstRow ? `||${c}||` : `|${c}|`).join('');
        // wiki markup 表格格式：标题行 ||cell||cell|| ，数据行 |cell|cell|
        if (isFirstRow) {
          result.push(cells.map(c => `||${c}`).join('') + '||');
        } else {
          result.push(cells.map(c => `|${c}`).join('') + '|');
        }
      }
      continue;
    }

    // 引用块
    if (line.startsWith('> ')) {
      result.push(`{quote}${line.slice(2)}{quote}`);
      continue;
    }

    // 无序列表
    const ulMatch = line.match(/^(\s*)[-*]\s+(.+)/);
    if (ulMatch) {
      const depth = ulMatch[1].length;
      const indent = '*'.repeat(Math.floor(depth / 2) + 1);
      result.push(`${indent} ${ulMatch[2]}`);
      continue;
    }

    // 有序列表
    const olMatch = line.match(/^(\s*)\d+\.\s+(.+)/);
    if (olMatch) {
      const depth = olMatch[1].length;
      const indent = '#'.repeat(Math.floor(depth / 2) + 1);
      result.push(`${indent} ${olMatch[2]}`);
      continue;
    }

    // 空行
    if (line.trim() === '') { result.push(''); continue; }

    // 普通段落：处理加粗、斜体、链接
    let processed = line;
    // **bold** → *bold* (Confluence wiki markup: *bold*)
    // 先用占位符保护加粗，避免被斜体规则二次匹配
    processed = processed.replace(/\*\*(.+?)\*\*/g, '\x00BOLD\x01$1\x00/BOLD\x01');
    // *italic* → _italic_ (需避免匹配列表标记)
    processed = processed.replace(/(?<!\w)\*(.+?)\*(?!\w)/g, '_$1_');
    // 还原占位符
    processed = processed.replace(/\x00BOLD\x01(.+?)\x00\/BOLD\x01/g, '*$1*');
    // [text](url) → [text|url]
    processed = processed.replace(/\[(.+?)\]\((.+?)\)/g, '[$1|$2]');

    result.push(processed);
  }

  return result.join('\n');
}

// ── API 函数 ──────────────────────────────────────────────────

function getPageUrl(pageId) {
  return `${DISPLAY_URL}/pages/viewpage.action?pageId=${pageId}`;
}

async function findSpaceKey(spaceName, opts = {}) {
  const { fuzzy = true, limit = 10 } = opts;
  const params = `query=${encodeURIComponent(spaceName)}&type=global&status=current&pageSize=${limit}`;
  const endpoint = `${CONFLUENCE_URL}/rest/spacedirectory/1/search?${params}`;
  const result = await request(endpoint);
  const spaces = result?.spaces || result?.results || [];
  const toCandidate = s => ({ key: s.key, name: s.displayName || s.name });
  // 优先精确匹配
  const exact = spaces.find(s => s.name === spaceName || s.displayName === spaceName);
  if (exact) return { key: exact.key, match: 'exact', candidates: [] };
  // 模糊匹配（子串包含）
  if (fuzzy) {
    const fuzzyMatches = spaces.filter(s =>
      (s.name && s.name.includes(spaceName)) ||
      (s.displayName && s.displayName.includes(spaceName))
    );
    if (fuzzyMatches.length === 1) return { key: fuzzyMatches[0].key, match: 'fuzzy', candidates: [] };
    if (fuzzyMatches.length > 1) return { key: null, match: 'ambiguous', candidates: fuzzyMatches.map(toCandidate) };
  }
  return { key: null, match: 'none', candidates: spaces.slice(0, 5).map(toCandidate) };
}

async function searchPages(query, spaceKey, limit = 25) {
  let cql = `text ~ "${query}"`;
  if (spaceKey) {
    cql += ` and space = "${spaceKey}"`;
  }
  const params = `cql=${encodeURIComponent(cql)}&limit=${Math.min(limit, 100)}`;
  const result = await request(`search?${params}`);
  return result.results || [];
}

function getPage(pageId, expand = 'body.storage,version,space') {
  return request(`content/${pageId}?expand=${expand}`);
}

function parseWikiUrl(url) {
  if (!url || typeof url !== 'string') return null;
  // 格式 1: viewpage.action?pageId=<ID>
  const m1 = url.match(/[?&]pageId=(\d+)/);
  if (m1) return { pageId: m1[1], spaceKey: null, pageTitle: null };
  // 格式 2: display/<spaceKey>/<pageTitle>
  const m2 = url.match(/\/display\/([^/]+)\/([^?#]+)/);
  if (m2) return {
    pageId: null,
    spaceKey: decodeURIComponent(m2[1]),
    pageTitle: decodeURIComponent(m2[2]).replace(/\+/g, ' '),
  };
  return null;
}

function createPage(title, content, spaceKey, parentId) {
  const body = {
    type:  'page',
    title,
    space: { key: spaceKey },
    body:  { storage: { value: content, representation: 'storage' } },
  };
  if (parentId) body.ancestors = [{ id: String(parentId) }];
  return request('content', 'POST', body);
}

/**
 * 使用 markdown macro 创建页面（推荐）
 * Markdown 内容会被包裹在 Confluence markdown macro 中，原生渲染
 */
async function createPageWithMarkdown(title, markdown, spaceKey, parentId) {
  const page = await createPage(title, wrapMarkdownMacro(markdown), spaceKey, parentId);
  return { id: page.id, title: page.title, url: getPageUrl(page.id) };
}

/**
 * 使用 wiki representation 创建页面
 * 传入 Confluence Wiki Markup，Confluence 自动转为 XHTML
 */
async function createPageWithWiki(title, wikiMarkup, spaceKey, parentId) {
  const body = {
    type:  'page',
    title,
    space: { key: spaceKey },
    body:  { wiki: { value: wikiMarkup, representation: 'wiki' } },
  };
  if (parentId) body.ancestors = [{ id: String(parentId) }];
  const page = await request('content', 'POST', body);
  return { id: page.id, title: page.title, url: getPageUrl(page.id) };
}

async function updatePage(pageId, content, title, version) {
  const current    = await getPage(pageId, 'version');
  const newVersion = (version !== undefined ? version : current.version.number) + 1;
  const body = {
    id:      pageId,
    type:    current.type,
    title:   title || current.title,
    version: { number: newVersion },
    body:    { storage: { value: content, representation: 'storage' } },
  };
  return request(`content/${pageId}`, 'PUT', body);
}

/**
 * 使用 markdown macro 更新页面（推荐）
 * Markdown 内容会被包裹在 Confluence markdown macro 中，原生渲染
 */
async function updatePageWithMarkdown(pageId, markdown, title, version) {
  const page = await updatePage(pageId, wrapMarkdownMacro(markdown), title, version);
  return { id: page.id, title: page.title, version: page.version.number, url: getPageUrl(page.id) };
}

/**
 * 使用 wiki representation 更新页面
 * 传入 Confluence Wiki Markup，Confluence 自动转为 XHTML
 */
async function updatePageWithWiki(pageId, wikiMarkup, title, version) {
  const current    = await getPage(pageId, 'version');
  const newVersion = (version !== undefined ? version : current.version.number) + 1;
  const body = {
    id:      pageId,
    type:    current.type,
    title:   title || current.title,
    version: { number: newVersion },
    body:    { wiki: { value: wikiMarkup, representation: 'wiki' } },
  };
  const page = await request(`content/${pageId}`, 'PUT', body);
  return { id: page.id, title: page.title, version: page.version.number, url: getPageUrl(page.id) };
}

async function search(query, spaceKey, limit = 25) {
  const results = await searchPages(query, spaceKey, limit);
  return results
    .filter((r) => r.type === 'page' || (r.content && r.content.type === 'page'))
    .map((r) => {
      const id    = r.id || r.content?.id;
      const title = r.title || r.content?.title;
      return { id, title, url: getPageUrl(id), excerpt: r.excerpt || '' };
    });
}

async function get(pageId) {
  const page = await getPage(pageId);
  return {
    id:        page.id,
    title:     page.title,
    version:   page.version.number,
    spaceKey:  page.space?.key || null,
    content:   page.body?.storage?.value || '',
    url:       getPageUrl(pageId),
  };
}

async function create(title, content, spaceKey, parentId) {
  const page = await createPage(title, content, spaceKey, parentId);
  return { id: page.id, title: page.title, url: getPageUrl(page.id) };
}

async function update(pageId, content, title, version) {
  const page = await updatePage(pageId, content, title, version);
  return { id: page.id, title: page.title, version: page.version.number, url: getPageUrl(page.id) };
}

async function getPageChildren(pageId, limit = 25) {
  const params = `limit=${Math.min(limit, 100)}`;
  const result = await request(`content/${pageId}/child/page?${params}`);
  return (result.results || []).map(p => ({
    id: p.id,
    title: p.title,
    url: getPageUrl(p.id),
  }));
}

async function getAttachments(pageId, limit = 25) {
  const params = `limit=${Math.min(limit, 100)}`;
  const result = await request(`content/${pageId}/child/attachment?${params}`);
  return (result.results || []).map(a => ({
    id: a.id,
    title: a.title,
    fileSize: a.extensions?.fileSize,
    mediaType: a.extensions?.mediaType,
    downloadUrl: `${CONFLUENCE_URL}${a._links?.download || ''}`,
  }));
}

async function downloadAttachment(pageId, filename, outputDir = '.') {
  const attachments = await getAttachments(pageId);
  const att = attachments.find(a => a.title === filename);
  if (!att) throw new Error(`附件 "${filename}" 不存在。可用附件: ${attachments.map(a => a.title).join(', ')}`);

  const downloadUrl = att.downloadUrl;
  const outPath = path.join(outputDir, filename);
  const outputPath = path.resolve(outPath);

  return new Promise((resolve, reject) => {
    const parsed = new URL(downloadUrl);
    const isHttps = parsed.protocol === 'https:';
    const lib = isHttps ? https : http;

    let authPath = parsed.pathname + parsed.search;
    authPath += (authPath.includes('?') ? '&' : '?') + `token=${encodeURIComponent(TOKEN)}`;

    const options = {
      hostname: parsed.hostname,
      ...(parsed.port ? { port: Number(parsed.port) } : {}),
      path: authPath,
      method: 'GET',
    };

    const req = lib.request(options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // 跟随重定向到最终下载地址
        const redirectUrl = res.headers.location;
        const rParsed = new URL(redirectUrl);
        const rIsHttps = rParsed.protocol === 'https:';
        const rLib = rIsHttps ? https : http;
        let rAuthPath = rParsed.pathname + rParsed.search;
        rAuthPath += (rAuthPath.includes('?') ? '&' : '?') + `token=${encodeURIComponent(TOKEN)}`;
        const rOpts = {
          hostname: rParsed.hostname,
          ...(rParsed.port ? { port: Number(rParsed.port) } : {}),
          path: rAuthPath,
          method: 'GET',
        };
        const rReq = rLib.request(rOpts, (rRes) => {
          if (rRes.statusCode >= 400) {
            const chunks = [];
            rRes.on('data', c => chunks.push(c));
            rRes.on('end', () => reject(new Error(`Download Error (${rRes.statusCode}): ${Buffer.concat(chunks).toString()}`)));
            return;
          }
          const ws = fs.createWriteStream(outputPath);
          rRes.pipe(ws);
          ws.on('finish', () => resolve({ path: outputPath, size: ws.bytesWritten }));
          ws.on('error', (e) => reject(e));
        });
        rReq.on('error', (e) => reject(new Error(`Network Error: ${e.message}`)));
        rReq.end();
        return;
      }
      if (res.statusCode >= 400) {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => reject(new Error(`Download Error (${res.statusCode}): ${Buffer.concat(chunks).toString()}`)));
        return;
      }
      const ws = fs.createWriteStream(outputPath);
      res.pipe(ws);
      ws.on('finish', () => resolve({ path: outputPath, size: ws.bytesWritten }));
      ws.on('error', (e) => reject(e));
    });

    req.on('error', (e) => reject(new Error(`Network Error: ${e.message}`)));
    req.end();
  });
}

/**
 * 创建博客文章（type=blogpost），会出现在目标空间的「最近博客 / Recent Blog Posts」中。
 * 与 createPage 的唯一区别是 content.type 为 'blogpost'（页面为 'page'）。
 * content 为 Confluence XHTML storage 内容。
 * 返回 { id, title, type, url }。
 */
async function createBlogPost(title, content, spaceKey) {
  const body = {
    type:  'blogpost',
    title,
    space: { key: spaceKey },
    body:  { storage: { value: content, representation: 'storage' } },
  };
  return request('content', 'POST', body);
}

/**
 * 使用 markdown macro 创建博客文章（推荐）。
 * Markdown 内容会被包裹在 Confluence markdown macro 中，原生渲染，
 * 与 createPageWithMarkdown 的用法一致，仅 content.type 为 'blogpost'。
 * 返回 { id, title, type, url }。
 */
async function createBlogWithMarkdown(title, markdown, spaceKey) {
  const post = await createBlogPost(title, wrapMarkdownMacro(markdown), spaceKey);
  return { id: post.id, title: post.title, type: post.type, url: getPageUrl(post.id) };
}

module.exports = {
  CONFLUENCE_URL,
  DISPLAY_URL,
  API_BASE,
  request,
  findSpaceKey,
  searchPages,
  getPage,
  parseWikiUrl,
  createPage,
  createPageWithMarkdown,
  createPageWithWiki,
  updatePage,
  updatePageWithMarkdown,
  updatePageWithWiki,
  getPageUrl,
  wrapMarkdownMacro,
  markdownToWikiMarkup,
  search,
  get,
  create,
  update,
  getPageChildren,
  getAttachments,
  downloadAttachment,
  createBlogPost,
  createBlogWithMarkdown,
};
