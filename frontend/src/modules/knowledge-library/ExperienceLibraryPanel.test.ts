import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ExperienceLibraryPanel from './ExperienceLibraryPanel.vue';

const FILES = [
  { path: "HCI/节点's 经验.md", size: 300 },
  { path: 'HCI/下一篇.md', size: 190 },
];

let fetchCalls: string[];
let filesResponse: unknown;
let statsResponse: unknown;
let commitsResponse: unknown;
let idsResponse: unknown;
let searchHandler: (url: URL) => unknown;
let fileHandler: (path: string) => unknown;
let deferSearch = false;
let searchDeferred: { q: string; resolve: (body: unknown) => void }[] = [];
let deferFile = false;
let fileDeferred: { path: string; resolve: (body: unknown) => void }[] = [];
let deferTree = false;
let treeDeferred: { resolve: (body: unknown) => void }[] = [];
let deferStats = false;
let statsDeferred: { resolve: (body: unknown) => void }[] = [];
let deferCommits = false;
let commitsDeferred: { resolve: (body: unknown) => void }[] = [];
const reports: string[] = [];

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: async () => body });
}

function markdownHtml(md: string): string {
  if (md.includes('下一篇标题')) return '<h1>下一篇标题</h1><p>第二篇内容</p>';
  if (md.includes('99a46443')) {
    return '<h1>正文标题</h1><p>经验ID 99a46443 的说明</p>';
  }
  if (md.includes('正文标题')) {
    return (
      '<h1>正文标题</h1>' +
      '<h2>目录</h2>' +
      '<p><a href="%E4%B8%8B%E4%B8%80%E7%AF%87.md">继续阅读</a> ' +
      '<a href="?platform_product=hci#%E7%9B%AE%E5%BD%95">目录链接</a> ' +
      '<a href="#%E7%9B%AE%E5%BD%95">纯锚点</a> ' +
      '<a href="https://example.com/x">外链</a> ' +
      '<a href="https://example.com/%E5%A4%96%E9%83%A8.md">外部md</a></p>'
    );
  }
  return `<pre>${md}</pre>`;
}

beforeEach(() => {
  (HTMLElement.prototype as unknown as { scrollTo?: () => void }).scrollTo = () => undefined;
  fetchCalls = [];
  reports.length = 0;
  deferSearch = false;
  deferFile = false;
  searchDeferred = [];
  fileDeferred = [];
  deferTree = false;
  treeDeferred = [];
  deferStats = false;
  statsDeferred = [];
  deferCommits = false;
  commitsDeferred = [];
  filesResponse = { success: true, branch: 'main', head: 'abcdef9876', files: FILES, stale: false };
  statsResponse = {
    success: true,
    total: 2,
    category: { 简单经验: 2 },
    category_order: ['简单经验', '复杂经验', '临时经验'],
    env_dist: { hci: 2 },
    env_types: ['hci', 'scp', 'acg'],
    conclusion_dist: { bug: 1 },
    activity_note: '按条目统计',
    activity_unit: 'entry',
    recent_windows: [{ key: '7d', label: '近一周' }],
    recent_activity: {
      '7d': {
        add: 1,
        modify: 0,
        by_author: { 张三: { add: 1, modify: 0 } },
        by_author_category: { 张三: { 简单经验: 1 } },
      },
    },
    by_author_category: { 张三: { 简单经验: 2 } },
    by_author_activity: { 张三: { add: 1, modify: 0 } },
  };
  commitsResponse = {
    success: true,
    limit: 20,
    repo_url: 'https://git.example/repo',
    commits: [
      {
        shortSha: 'abc123', sha: 'abc12345', subject: '维护节点经验', author: 'QA',
        date: '2026-01-02T03:04:05', files: ['HCI/经验.md'], body: '详细说明',
        authorEmail: 'qa@example.com',
      },
      { shortSha: 'def456', subject: '无文件变更', author: '李四', date: '2026-01-03T03:04:05', files: [] },
    ],
  };
  idsResponse = { success: true, ids: { '99a46443': 'HCI/经验ID.md' } };
  searchHandler = (url) => ({
    success: true,
    query: url.searchParams.get('q') || '',
    total: 1,
    hits: [{ path: "HCI/节点's 经验.md", snippets: [{ line: 3, text: '节点恢复步骤' }] }],
  });
  fileHandler = (path) => {
    if (path === 'HCI/下一篇.md') return { success: true, content: '# 下一篇标题' };
    if (path === 'HCI/坏文件.md') return { success: false, error: 'FILE_NOT_FOUND' };
    if (path === 'HCI/经验ID.md') return { success: true, content: '# 正文标题\n\n| **经验ID** | 99a46443 |' };
    return { success: true, content: '# 正文标题\n\n[继续阅读](下一篇.md)' };
  };

  vi.stubGlobal('fetch', vi.fn((input: string) => {
    const url = String(input);
    fetchCalls.push(url);
    if (url === '/api/testclaw/experience-library/files') {
      if (deferTree) {
        return new Promise((resolve) => {
          treeDeferred.push({
            resolve: (body) => resolve({ ok: true, status: 200, json: async () => body }),
          });
        });
      }
      return jsonResponse(filesResponse);
    }
    if (url.startsWith('/api/testclaw/experience-library/files/')) {
      const raw = url.slice('/api/testclaw/experience-library/files/'.length);
      const path = decodeURIComponent(raw);
      if (deferFile) {
        return new Promise((resolve) => {
          fileDeferred.push({
            path,
            resolve: (body) => resolve({ ok: true, status: 200, json: async () => body }),
          });
        });
      }
      return jsonResponse(fileHandler(path));
    }
    if (url.startsWith('/api/testclaw/experience-library/search?')) {
      const parsed = new URL('http://x' + url);
      if (deferSearch) {
        return new Promise((resolve) => {
          searchDeferred.push({
            q: parsed.searchParams.get('q') || '',
            resolve: (body) => resolve({ ok: true, status: 200, json: async () => body }),
          });
        });
      }
      return jsonResponse(searchHandler(parsed));
    }
    if (url === '/api/testclaw/experience-library/stats') {
      if (deferStats) {
        return new Promise((resolve) => {
          statsDeferred.push({
            resolve: (body) => resolve({ ok: true, status: 200, json: async () => body }),
          });
        });
      }
      return jsonResponse(statsResponse);
    }
    if (url.startsWith('/api/testclaw/experience-library/commits')) {
      if (deferCommits) {
        return new Promise((resolve) => {
          commitsDeferred.push({
            resolve: (body) => resolve({ ok: true, status: 200, json: async () => body }),
          });
        });
      }
      return jsonResponse(commitsResponse);
    }
    if (url === '/api/testclaw/experience-library/ids') return jsonResponse(idsResponse);
    return jsonResponse({ success: false, error: 'unexpected' }, false, 404);
  }));
  vi.stubGlobal('open', vi.fn(() => null));
  (window as unknown as { showToast: (m: string, t?: string) => void }).showToast = (m, t) => {
    reports.push(`${t || ''}:${m}`);
  };
  (window as unknown as { formatMessageContent: (md: string, opts?: object) => string }).formatMessageContent =
    (md, opts) => {
      reports.push(`opts:${JSON.stringify(opts)}`);
      return markdownHtml(md);
    };
  localStorage.clear();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as unknown as { formatMessageContent?: unknown }).formatMessageContent;
  document.body.innerHTML = '';
  localStorage.clear();
});

async function mountPanel() {
  const w = mount(ExperienceLibraryPanel, { attachTo: document.body });
  await flushPromises();
  return w;
}

async function activate(w: VueWrapper, expId?: string) {
  const vm = w.vm as unknown as { activate: (id?: string) => Promise<void> };
  await vm.activate(expId);
  await flushPromises();
  await flushPromises();
  return w;
}

async function expandCollapse(w: VueWrapper, title: string) {
  const item = w
    .findAll('.n-collapse-item')
    .find((node) => node.text().includes(title));
  expect(item, `折叠面板 ${title}`).toBeTruthy();
  const header = item!.find('.n-collapse-item__header-main');
  expect(header.exists(), `折叠面板 ${title} 标题`).toBe(true);
  await header.trigger('click');
  await flushPromises();
  await flushPromises();
  return header;
}

function openButton(name: string): HTMLButtonElement {
  const button = [...document.querySelectorAll('button')].find((b) =>
    (b.textContent || '').includes(name),
  ) as HTMLButtonElement | undefined;
  expect(button, `按钮 ${name}`).toBeTruthy();
  return button!;
}

describe('ExperienceLibraryPanel · 文件树与正文', () => {
  it('activate 加载文件树/统计/提交，目录折叠存 localStorage 且可展开/收起', async () => {
    const w = await mountPanel();
    // 还没加载时头部不显示 " @ "
    expect(w.find('#el-head').text()).toBe('');
    await activate(w);
    expect(fetchCalls).toEqual(expect.arrayContaining([
      '/api/testclaw/experience-library/files',
      '/api/testclaw/experience-library/stats',
      '/api/testclaw/experience-library/commits?limit=20',
    ]));
    expect(w.find('#el-head').text()).toBe('main @ abcdef98');
    expect(w.find('.el-dir-head').attributes('aria-expanded')).toBe('true');
    expect(w.findAll('.el-file-item')).toHaveLength(2);
    expect(w.find('.el-file-item').text()).toContain("节点's 经验.md");
    expect(w.find('.el-file-item').text()).toContain('300 B');

    await w.find('.el-dir-head').trigger('click');
    expect(w.find('.el-dir-head').attributes('aria-expanded')).toBe('false');
    expect(w.findAll('.el-file-item')).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem('el:tree:collapsed') || '[]')).toEqual(['HCI']);

    await w.find('.el-dir-head').trigger('click');
    expect(w.findAll('.el-file-item')).toHaveLength(2);
    expect(JSON.parse(localStorage.getItem('el:tree:collapsed') || '[]')).toEqual([]);
    w.unmount();
  });

  it('初始折叠状态从 localStorage 恢复', async () => {
    localStorage.setItem('el:tree:collapsed', JSON.stringify(['HCI']));
    const w = await mountPanel();
    await activate(w);
    expect(w.find('.el-dir-head').attributes('aria-expanded')).toBe('false');
    expect(w.findAll('.el-file-item')).toHaveLength(0);
    w.unmount();
  });

  it('点击文件加载正文：标题变为路径、复用 Markdown 渲染、标题加锚点 id、外链新标签', async () => {
    const w = await mountPanel();
    await activate(w);
    await w.find('.el-file-item').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-editor-title').text()).toBe("HCI/节点's 经验.md");
    expect(w.find('#el-view').text()).toContain('正文标题');
    const h1 = w.find('#el-view h1');
    expect(h1.attributes('id')).toBe('正文标题');
    expect(w.find('#el-view h2').attributes('id')).toBe('目录');
    const external = w.find('#el-view a[href="https://example.com/x"]');
    expect(external.attributes('target')).toBe('_blank');
    expect(external.attributes('rel')).toBe('noopener noreferrer');
    // 带协议的 .md 链接也按外链处理，不当作经验库相对文件
    const externalMd = w.find('#el-view a[href="https://example.com/%E5%A4%96%E9%83%A8.md"]');
    expect(externalMd.attributes('target')).toBe('_blank');
    // 经验正文走 allowRelativeLinks 渲染
    expect(reports.some((r) => r.includes('"allowRelativeLinks":true'))).toBe(true);
    w.unmount();
  });

  it('点击正文内相对 .md 链接在当前页打开；点击页内锚点滚动到标题', async () => {
    const w = await mountPanel();
    await activate(w);
    await w.find('.el-file-item').trigger('click');
    await flushPromises();
    await flushPromises();

    const view = w.find('#el-view').element as HTMLElement;
    const scrollSpy = vi.fn();
    view.scrollTo = scrollSpy as unknown as HTMLElement['scrollTo'];
    // 纯锚点
    await w.find('#el-view a[href="#%E7%9B%AE%E5%BD%95"]').trigger('click');
    expect(scrollSpy).toHaveBeenCalledTimes(1);
    // platform-product.js 改写过、带 product 参数的同页锚点仍按页内锚点滚动
    await w.find('#el-view a[href="?platform_product=hci#%E7%9B%AE%E5%BD%95"]').trigger('click');
    expect(scrollSpy).toHaveBeenCalledTimes(2);

    await w.find('#el-view a[href="%E4%B8%8B%E4%B8%80%E7%AF%87.md"]').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(fetchCalls.some((u) => u === '/api/testclaw/experience-library/files/HCI/%E4%B8%8B%E4%B8%80%E7%AF%87.md')).toBe(true);
    expect(w.find('#el-editor-title').text()).toBe('HCI/下一篇.md');
    expect(w.find('#el-view').text()).toContain('下一篇标题');
    w.unmount();
  });

  it('读取失败显示“读取失败：原因”', async () => {
    filesResponse = {
      success: true, branch: 'main', head: 'abcdef9876',
      files: [{ path: 'HCI/坏文件.md', size: 10 }],
    };
    const w = await mountPanel();
    await activate(w);
    await w.find('.el-file-item').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-view').text()).toContain('读取失败：FILE_NOT_FOUND');
    w.unmount();
  });

  it('文件树加载失败显示翻译后的错误；同步 stale 显示警告', async () => {
    filesResponse = { success: false, error: 'REPO_UNAVAILABLE' };
    statsResponse = { success: false, error: 'REPO_UNAVAILABLE' };
    commitsResponse = { success: false, error: 'REPO_UNAVAILABLE' };
    const w = await mountPanel();
    await activate(w);
    expect(w.find('#el-file-tree').text()).toContain('经验仓库暂不可用');
    w.unmount();
  });

  it('同步失败（stale）显示警告与本地副本短哈希', async () => {
    filesResponse = { ...(filesResponse as object), stale: true, sync_warning: '拉取失败，用本地副本' };
    statsResponse = { ...(statsResponse as object), stale: true, sync_warning: '拉取失败，用本地副本', head: 'abcdef9876' };
    const w = await mountPanel();
    await activate(w);
    await flushPromises();
    expect(w.find('#el-sync-warning').text()).toContain('拉取失败，用本地副本');
    expect(w.find('#el-sync-warning').text()).toContain('（本地副本 abcdef98）');
    w.unmount();
  });
});

describe('ExperienceLibraryPanel · 搜索', () => {
  it('输入 300ms 防抖后搜索，命中点击打开；清空恢复文件树', async () => {
    vi.useFakeTimers();
    const w = await mountPanel();
    await activate(w);
    expect(w.find('#el-search-clear').isVisible()).toBe(false);

    const input = document.getElementById('el-search-input') as HTMLInputElement;
    input.value = '节点';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    expect(fetchCalls.some((u) => u.includes('/search?q='))).toBe(false);

    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await flushPromises();
    expect(fetchCalls.some((u) => u === '/api/testclaw/experience-library/search?q=' + encodeURIComponent('节点'))).toBe(true);
    expect(w.find('#el-search-results').text()).toContain('命中 1 个文件');
    expect(w.find('#el-search-results').text()).toContain('L3 · 节点恢复步骤');
    expect(w.find('#el-file-tree').element as HTMLElement).toHaveProperty('style.display', 'none');
    expect(w.find('#el-search-clear').isVisible()).toBe(true);

    const hit = w.find('.kb-search-hit');
    await hit.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-editor-title').text()).toBe("HCI/节点's 经验.md");

    await w.find('#el-search-clear').trigger('click');
    await flushPromises();
    expect((document.getElementById('el-search-input') as HTMLInputElement).value).toBe('');
    expect(w.find('#el-search-clear').isVisible()).toBe(false);
    expect((w.find('#el-file-tree').element as HTMLElement).style.display).not.toBe('none');
    w.unmount();
    vi.useRealTimers();
  });

  it('搜索无结果显示“没有匹配”；清空输入立即恢复树', async () => {
    vi.useFakeTimers();
    searchHandler = (url) => ({ success: true, query: url.searchParams.get('q') || '', total: 0, hits: [] });
    const w = await mountPanel();
    await activate(w);
    const input = document.getElementById('el-search-input') as HTMLInputElement;
    input.value = '不存在的词';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-search-results').text()).toContain('没有匹配「不存在的词」的经验');

    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    expect((w.find('#el-file-tree').element as HTMLElement).style.display).not.toBe('none');
    w.unmount();
    vi.useRealTimers();
  });

  it('搜索过期响应被丢弃：只显示最后一次查询的结果', async () => {
    vi.useFakeTimers();
    const w = await mountPanel();
    await activate(w);
    deferSearch = true;
    const input = document.getElementById('el-search-input') as HTMLInputElement;
    input.value = '一';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    input.value = '二';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(searchDeferred.map((d) => d.q)).toEqual(['一', '二']);

    searchDeferred[1].resolve({
      success: true, query: '二', total: 1,
      hits: [{ path: 'HCI/最新.md', snippets: [] }],
    });
    await flushPromises();
    await flushPromises();
    searchDeferred[0].resolve({
      success: true, query: '一', total: 1,
      hits: [{ path: 'HCI/过期.md', snippets: [] }],
    });
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-search-results').text()).toContain('最新.md');
    expect(w.find('#el-search-results').text()).not.toContain('过期.md');
    w.unmount();
    vi.useRealTimers();
  });

  it('文件读取过期响应被丢弃：只显示最后一次点击的文件', async () => {
    const w = await mountPanel();
    await activate(w);
    deferFile = true;
    const items = w.findAll('.el-file-item');
    await items[0].trigger('click');
    await flushPromises();
    await items[1].trigger('click');
    await flushPromises();
    expect(fileDeferred.map((d) => d.path)).toEqual(["HCI/节点's 经验.md", 'HCI/下一篇.md']);

    fileDeferred[1].resolve({ success: true, content: '# 下一篇标题' });
    await flushPromises();
    await flushPromises();
    fileDeferred[0].resolve({ success: true, content: '# 正文标题' });
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-editor-title').text()).toBe('HCI/下一篇.md');
    expect(w.find('#el-view').text()).toContain('下一篇标题');
    expect(w.find('#el-view').text()).not.toContain('正文标题');
    w.unmount();
  });

  it('搜索请求失败显示错误信息', async () => {
    vi.useFakeTimers();
    searchHandler = () => ({ success: false, error: 'SEARCH_FAILED' });
    const w = await mountPanel();
    await activate(w);
    const input = document.getElementById('el-search-input') as HTMLInputElement;
    input.value = '节点';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-search-results').text()).toContain('SEARCH_FAILED');
    w.unmount();
    vi.useRealTimers();
  });
});

describe('ExperienceLibraryPanel · expId 深链', () => {
  it('按 /ids 索引定位文件并高亮命中 ID', async () => {
    const w = await mountPanel();
    await activate(w, '99A46443');
    await flushPromises();
    await flushPromises();
    expect(fetchCalls).toContain('/api/testclaw/experience-library/ids');
    expect(w.find('#el-editor-title').text()).toBe('HCI/经验ID.md');
    const mark = w.find('#el-view mark.el-exp-highlight');
    expect(mark.exists()).toBe(true);
    expect(mark.text()).toBe('99a46443');
    w.unmount();
  });

  it('索引没有时退回全文搜索定位', async () => {
    idsResponse = { success: true, ids: {} };
    searchHandler = (url) => {
      if (url.searchParams.get('q') === '99a46443') {
        return { success: true, query: '99a46443', total: 1, hits: [{ path: 'HCI/经验ID.md', snippets: [] }] };
      }
      return { success: true, query: url.searchParams.get('q') || '', total: 0, hits: [] };
    };
    const w = await mountPanel();
    await activate(w, '99a46443');
    await flushPromises();
    await flushPromises();
    expect(fetchCalls).toContain('/api/testclaw/experience-library/search?q=99a46443&limit=1');
    expect(w.find('#el-view mark.el-exp-highlight').exists()).toBe(true);
    w.unmount();
  });

  it('索引与搜索都找不到时提示未找到', async () => {
    idsResponse = { success: true, ids: {} };
    searchHandler = (url) => ({ success: true, query: url.searchParams.get('q') || '', total: 0, hits: [] });
    const w = await mountPanel();
    await activate(w, 'deadbeef');
    await flushPromises();
    expect(reports).toContain('error:未在经验库中找到 deadbeef');
    w.unmount();
  });

  it('非法 expId 不发起定位请求', async () => {
    const w = await mountPanel();
    await activate(w, 'xyz');
    await flushPromises();
    expect(fetchCalls).not.toContain('/api/testclaw/experience-library/ids');
    w.unmount();
  });
});

describe('ExperienceLibraryPanel · 经验统计', () => {
  it('展开经验统计：KPI、结论分布、产品覆盖、按人与窗口切换、口径说明', async () => {
    const w = await mountPanel();
    await activate(w);
    await expandCollapse(w, '经验统计');

    expect(w.find('#el-stats').text()).toContain('经验总数');
    expect(w.find('#el-stats').text()).toContain('结论分布');
    expect(w.find('#el-stats').text()).toContain('产品覆盖');
    expect(w.find('#el-stats').text()).toContain('按人');
    expect(w.find('#el-stats').text()).toContain('张三');
    expect(w.find('#el-stats').text()).toContain('合计');
    expect(w.find('#el-stats').text()).toContain('100%');
    expect(w.find('#el-stats-note').text()).toBe('活跃度：按条目统计');

    // 切换到「近一周」窗口：显示窗口合计与「新增 · 修改；分类 = 窗口内新增」
    const weekBtn = openButton('近一周');
    weekBtn.click();
    await flushPromises();
    expect(w.find('#el-stats').text()).toContain('近一周：');
    expect(w.find('#el-stats').text()).toContain('+1');
    expect(w.find('#el-stats').text()).toContain('（新增 · 修改；分类 = 窗口内新增）');
    // 分类列表头带窗口口径提示
    const catHeader = w.findAll('#el-stats th').find((th) => th.text().includes('简单'));
    expect(catHeader?.find('span').attributes('title')).toBe('近一周内新增的条目数（修改不计）');
    w.unmount();
  });

  it('统计加载失败显示错误', async () => {
    statsResponse = { success: false, error: 'FETCH_FAILED' };
    const w = await mountPanel();
    await activate(w);
    await expandCollapse(w, '经验统计');
    expect(w.find('#el-stats').text()).toContain('平台拉取经验仓库失败');
    w.unmount();
  });
});

describe('ExperienceLibraryPanel · 提交历史', () => {
  it('展开提交历史，点击提交信息展开详情（改动文件、作者邮箱、commit）', async () => {
    const w = await mountPanel();
    await activate(w);
    await expandCollapse(w, '提交历史');

    expect(w.find('#el-commit-more').text()).toContain('仅展示最近 20 条');
    expect(w.find('#el-commit-more a').attributes('href')).toBe('https://git.example/repo');
    expect(w.find('.kb-commit-row').exists()).toBe(true);
    expect(w.text()).toContain('维护节点经验');

    const toggle = w.find('#el-commit-toggle-0');
    expect(toggle.exists()).toBe(true);
    expect(toggle.attributes('aria-expanded')).toBe('false');
    await toggle.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-commit-toggle-0').attributes('aria-expanded')).toBe('true');
    const detail = w.find('#el-commit-detail-0');
    expect(detail.exists()).toBe(true);
    expect(detail.text()).toContain('· HCI/经验.md');
    expect(detail.text()).toContain('详细说明');
    expect(detail.text()).toContain('作者邮箱：qa@example.com');
    expect(detail.text()).toContain('abc12345');
    const fileLine = [...detail.element.querySelectorAll('div')].find((d) => d.textContent === '· HCI/经验.md');
    expect(fileLine).toBeTruthy();

    await w.find('#el-commit-toggle-0').trigger('click');
    await flushPromises();
    expect(w.find('#el-commit-toggle-0').attributes('aria-expanded')).toBe('false');
    expect(w.find('#el-commit-detail-0').exists()).toBe(false);
    w.unmount();
  });

  it('点击展开箭头只切换一次（行点击与箭头事件不互相抵消）', async () => {
    const w = await mountPanel();
    await activate(w);
    await expandCollapse(w, '提交历史');

    const trigger = w.find('.n-data-table-expand-trigger');
    expect(trigger.exists()).toBe(true);
    await trigger.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-commit-toggle-0').attributes('aria-expanded')).toBe('true');
    expect(w.find('#el-commit-detail-0').exists()).toBe(true);

    await w.find('.n-data-table-expand-trigger').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-commit-toggle-0').attributes('aria-expanded')).toBe('false');
    expect(w.find('#el-commit-detail-0').exists()).toBe(false);
    w.unmount();
  });

  it('点击提交行其他单元格也能展开/收起', async () => {
    const w = await mountPanel();
    await activate(w);
    await expandCollapse(w, '提交历史');

    const row = w.find('.kb-commit-row');
    expect(row.exists()).toBe(true);
    const cells = row.findAll('td');
    const authorCell = cells.find((cell) => cell.text().includes('QA'));
    expect(authorCell).toBeTruthy();
    await authorCell!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#el-commit-toggle-0').attributes('aria-expanded')).toBe('true');
    await authorCell!.trigger('click');
    await flushPromises();
    expect(w.find('#el-commit-toggle-0').attributes('aria-expanded')).toBe('false');
    w.unmount();
  });

  it('提交历史加载失败显示错误', async () => {
    commitsResponse = { success: false, error: 'CLONE_FAILED' };
    const w = await mountPanel();
    await activate(w);
    await expandCollapse(w, '提交历史');
    expect(w.find('#el-commit-more').exists()).toBe(true);
    expect(w.find('.el-commits-state').exists() || w.find('.kb-error').exists()).toBe(true);
    expect(w.find('.kb-error').text()).toContain('平台克隆经验仓库失败');
    w.unmount();
  });

  it('无提交时表格显示空文案', async () => {
    commitsResponse = { success: true, limit: 20, commits: [], repo_url: '' };
    const w = await mountPanel();
    await activate(w);
    await expandCollapse(w, '提交历史');
    expect(w.text()).toContain('暂无提交');
    expect(w.find('#el-commit-more a').exists()).toBe(false);
    w.unmount();
  });
});

describe('ExperienceLibraryPanel · 让 AI 修改', () => {
  it('点击 AI修改经验 打开新标签并带 src=el 与文件路径提示词', async () => {
    const w = await mountPanel();
    await activate(w);
    await w.find('.el-file-item').trigger('click');
    await flushPromises();
    const btn = w.find('.el-ai-button');
    expect(btn.text()).toContain('AI修改经验');
    await btn.trigger('click');
    const openMock = window.open as unknown as ReturnType<typeof vi.fn>;
    expect(openMock).toHaveBeenCalledTimes(1);
    const target = String(openMock.mock.calls[0][0]);
    expect(openMock.mock.calls[0][1]).toBe('_blank');
    expect(target.startsWith('#ai-assistant?')).toBe(true);
    const query = new URLSearchParams(target.slice('#ai-assistant?'.length));
    expect(query.get('tab')).toBe('runtime');
    expect(query.get('src')).toBe('el');
    expect(query.get('prompt')).toContain("经验文件（相对路径）：HCI/节点's 经验.md");
    expect(localStorage.getItem('el:ai:thread')).toBeNull();
    w.unmount();
  });

  it('选中正文后浮出按钮，点击把选中文字带进提示词；点别处/滚动收起', async () => {
    const w = await mountPanel();
    await activate(w);
    await w.find('.el-file-item').trigger('click');
    await flushPromises();
    await flushPromises();

    const view = w.find('#el-view').element as HTMLElement;
    const heading = view.querySelector('h1') as HTMLElement;
    const anchorNode = heading.firstChild as Node;
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '正文',
      rangeCount: 1,
      anchorNode,
    } as unknown as Selection);
    view.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 100, clientY: 100 }));
    await flushPromises();
    await flushPromises();
    const floatBtn = document.getElementById('el-sel-float') as HTMLElement;
    expect(floatBtn).toBeTruthy();
    expect(floatBtn.style.display).not.toBe('none');

    // 点浮层按钮内部文字（naive-ui 的 span）不收起：真实鼠标会先 mousedown 再 click
    const innerSpan = floatBtn.querySelector('span') as HTMLElement;
    expect(innerSpan).toBeTruthy();
    innerSpan.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushPromises();
    expect(floatBtn.style.display).not.toBe('none');

    // 点击别处收起
    document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushPromises();
    expect(floatBtn.style.display).toBe('none');

    // 再次选中并点击按钮：带选中文字跳转
    view.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 120 }));
    await flushPromises();
    innerSpan.click();
    await flushPromises();
    const openMock = window.open as unknown as ReturnType<typeof vi.fn>;
    const target = String(openMock.mock.calls[0][0]);
    const query = new URLSearchParams(target.slice('#ai-assistant?'.length));
    expect(query.get('src')).toBe('el');
    expect(query.get('prompt')).toContain('要修改的就是这段文字');
    expect(query.get('prompt')).toContain('正文');

    // 滚动正文收起浮层
    view.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 120 }));
    await flushPromises();
    expect(floatBtn.style.display).not.toBe('none');
    view.dispatchEvent(new Event('scroll'));
    await flushPromises();
    expect(floatBtn.style.display).toBe('none');

    // 窗口 resize 收起浮层
    view.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 120 }));
    await flushPromises();
    expect(floatBtn.style.display).not.toBe('none');
    window.dispatchEvent(new Event('resize'));
    await flushPromises();
    expect(floatBtn.style.display).toBe('none');

    // 空选区（只有空白）不浮出
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '   ',
      rangeCount: 1,
      anchorNode,
    } as unknown as Selection);
    view.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 120, clientY: 120 }));
    await flushPromises();
    expect(floatBtn.style.display).toBe('none');
    expect(openMock).toHaveBeenCalledTimes(1);
    w.unmount();
  });
});

describe('ExperienceLibraryPanel · 刷新与销毁', () => {
  it('refresh() 重新拉取文件树、统计、提交历史', async () => {
    const w = await mountPanel();
    await activate(w);
    const before = fetchCalls.length;
    await (w.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    expect(fetchCalls.length).toBe(before + 3);
    expect(fetchCalls.slice(before)).toEqual(expect.arrayContaining([
      '/api/testclaw/experience-library/files',
      '/api/testclaw/experience-library/stats',
      '/api/testclaw/experience-library/commits?limit=20',
    ]));
    w.unmount();
  });

  it('销毁后清理定时器与事件监听', async () => {
    vi.useFakeTimers();
    const removeDoc = vi.spyOn(document, 'removeEventListener');
    const removeWin = vi.spyOn(window, 'removeEventListener');
    const w = await mountPanel();
    const input = document.getElementById('el-search-input') as HTMLInputElement;
    input.value = '节点';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    w.unmount();
    expect(removeDoc).toHaveBeenCalledWith('mousedown', expect.any(Function));
    expect(removeWin).toHaveBeenCalledWith('resize', expect.any(Function));
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchCalls.some((u) => u.includes('/search?q='))).toBe(false);
    vi.useRealTimers();
  });

  it('销毁后在途的文件响应.resolve 不抛错也不再渲染', async () => {
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => errors.push(e.error || e.message);
    window.addEventListener('error', onError);
    const w = await mountPanel();
    await activate(w);
    deferFile = true;
    const items = w.findAll('.el-file-item');
    await items[0].trigger('click');
    await flushPromises();
    const host = w.element as HTMLElement;
    w.unmount();
    fileDeferred[0].resolve({ success: true, content: '# 正文标题' });
    await flushPromises();
    expect(errors).toEqual([]);
    expect(document.getElementById('el-view')).toBeNull();
    expect(host.querySelector('#el-view')?.textContent || '').not.toContain('正文标题');
    window.removeEventListener('error', onError);
  });

  it('文件树/统计/提交历史的过期响应不覆盖新数据', async () => {
    const w = await mountPanel();
    deferTree = true;
    deferStats = true;
    deferCommits = true;
    const vm = w.vm as unknown as { activate: (id?: string) => Promise<void>; refresh: () => Promise<void> };
    const first = vm.activate();
    await flushPromises();
    expect(treeDeferred).toHaveLength(1);
    expect(statsDeferred).toHaveLength(1);
    expect(commitsDeferred).toHaveLength(1);

    deferTree = false;
    deferStats = false;
    deferCommits = false;
    filesResponse = {
      success: true, branch: 'main', head: 'newhead', stale: false,
      files: [{ path: 'HCI/新文件.md', size: 1 }],
    };
    await vm.refresh();
    await flushPromises();

    treeDeferred[0].resolve({
      success: true, branch: 'main', head: 'oldhead', stale: false,
      files: [{ path: 'HCI/旧文件.md', size: 1 }],
    });
    statsDeferred[0].resolve({ ...(statsResponse as Record<string, unknown>), total: 77 });
    commitsDeferred[0].resolve({
      success: true, limit: 20, repo_url: 'https://git.example/repo',
      commits: [{
        shortSha: 'dead0001', subject: '旧提交', author: '旧人',
        date: '2026-01-01T00:00:00', files: [],
      }],
    });
    await first;
    await flushPromises();
    await flushPromises();

    expect(w.text()).toContain('新文件.md');
    expect(w.text()).not.toContain('旧文件.md');
    await expandCollapse(w, '经验统计');
    expect(w.find('#el-stats').text()).not.toContain('77');
    await expandCollapse(w, '提交历史');
    expect(w.text()).toContain('维护节点经验');
    expect(w.text()).not.toContain('旧提交');
    w.unmount();
  });

  it('/ids 索引首次请求失败后不被永久缓存，后续深链仍会重试索引', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    const base = fetchMock.getMockImplementation()!;
    let idsAttempts = 0;
    let idsFailures = 1;
    fetchMock.mockImplementation((input: string) => {
      if (String(input) === '/api/testclaw/experience-library/ids') {
        idsAttempts += 1;
        if (idsFailures > 0) {
          idsFailures -= 1;
          return Promise.reject(new TypeError('network down'));
        }
      }
      return base(input);
    });
    searchHandler = (url) => ({ success: true, query: url.searchParams.get('q') || '', total: 0, hits: [] });
    const w = await mountPanel();
    await activate(w, '99a46443');
    expect(reports).toContain('error:未在经验库中找到 99a46443');
    expect(idsAttempts).toBe(1);

    await activate(w, '99a46443');
    await flushPromises();
    await flushPromises();
    expect(idsAttempts).toBe(2);
    expect(w.find('#el-editor-title').text()).toBe('HCI/经验ID.md');
    expect(w.find('#el-view mark.el-exp-highlight').exists()).toBe(true);
    w.unmount();
  });

  it('localStorage 读取抛错时 onMounted 仍注册事件监听', async () => {
    const docAdd = vi.spyOn(document, 'addEventListener');
    const winAdd = vi.spyOn(window, 'addEventListener');
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage denied');
    });
    const w = await mountPanel();
    try {
      expect(docAdd).toHaveBeenCalledWith('mousedown', expect.any(Function));
      expect(winAdd).toHaveBeenCalledWith('resize', expect.any(Function));
    } finally {
      getItem.mockRestore();
      w.unmount();
    }
  });
});
