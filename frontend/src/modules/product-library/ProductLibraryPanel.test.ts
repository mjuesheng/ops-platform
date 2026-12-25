import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ProductLibraryPanel from './ProductLibraryPanel.vue';

const OVERVIEW = {
  success: true,
  revision: 'r2026',
  card_count: 2,
  built_at: '2026-11-24T08:00:00Z',
  products: [{ value: 'hci', count: 1 }, { value: 'scp', count: 1 }],
  modules: [{ value: 'storage', label: '存储', level: 1, count: 1, total_count: 2 }],
  kinds: [{ value: 'configuration', count: 1 }, { value: 'behavior', count: 1 }],
  stale: false,
};

const CARD_1 = {
  knowledge_id: 'HCI-1001',
  product_id: 'hci',
  module_id: 'storage',
  module_title: '存储',
  module_path: [{ id: 'root', name_cn: '基础' }, { id: 'storage', name_cn: '存储' }],
  level: 2,
  content_status: 'filled',
  card_role: '核心',
  kind: 'configuration',
  title: '产品配置要点',
  status: 'published',
  source_role: '官方',
  normative_basis: true,
  approved_by: '张三',
  approved_at: '2026-11-24T08:00:00Z',
  review_due_at: '2027-11-24T08:00:00Z',
  source_id: 'doc-a',
  source_count: 3,
  source_statements: ['检查存储配置版本'],
  source_refs: [{ locator: 'p.1', source_id: 'doc-a', document_version: 'v2' }],
  derived_claims: ['派生一条'],
  knowledge_gaps: [{ gap: 1 }],
  scope: { version_selector: { versions: ['7.0.3'] }, editions: ['标准版'] },
};

const CARD_2 = {
  knowledge_id: 'SCP-2001',
  product_id: 'scp',
  module_id: 'net',
  module_title: '网络',
  level: 1,
  content_status: 'empty',
  kind: 'behavior',
  title: '第二张卡',
  status: 'published',
  source_id: 'doc-b',
  source_count: 1,
};

interface FetchCall {
  url: string;
  method: string;
}

interface DeferredCall {
  url: string;
  resolve: (body: unknown, ok?: boolean, status?: number) => void;
}

let fetchCalls: FetchCall[];
let cardsRequests: string[];
let overviewResponse: unknown;
let cardsHandler: (url: URL) => unknown;
let detailHandler: (id: string) => unknown;
let failCardsOnce = false;
let deferMode: { overview: boolean; cards: boolean; detail: boolean };
let pendingDeferred: DeferredCall[];

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: async () => body });
}

function deferCall(url: string): Promise<unknown> {
  return new Promise((resolve) => {
    pendingDeferred.push({
      url,
      resolve: (body, ok = true, status = 200) => resolve({ ok, status, json: async () => body }),
    });
  });
}

beforeEach(() => {
  // jsdom 没有 Element.scrollTo，naive-ui 下拉/滚动条滚动到选项时会调用它。
  (HTMLElement.prototype as unknown as { scrollTo?: () => void }).scrollTo = () => undefined;
  fetchCalls = [];
  cardsRequests = [];
  overviewResponse = OVERVIEW;
  failCardsOnce = false;
  deferMode = { overview: false, cards: false, detail: false };
  pendingDeferred = [];
  cardsHandler = (url) => {
    const page = Number(url.searchParams.get('page') || '1');
    const limit = Number(url.searchParams.get('limit') || '50');
    const all = [CARD_1, CARD_2];
    const start = (page - 1) * limit;
    return {
      success: true,
      revision: 'r2026',
      total: 60,
      page,
      limit,
      data: all.slice(start, start + limit),
    };
  };
  detailHandler = (id) => ({ success: true, revision: 'r2026', card: id === 'HCI-1001' ? CARD_1 : CARD_2 });

  vi.stubGlobal('fetch', vi.fn((input: string, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, method: init?.method || 'GET' });
    if (url === '/api/testclaw/product-library/overview') {
      if (deferMode.overview) return deferCall(url);
      return jsonResponse(overviewResponse);
    }
    if (url.startsWith('/api/testclaw/product-library/cards?')) {
      cardsRequests.push(url);
      if (deferMode.cards) return deferCall(url);
      if (failCardsOnce) {
        failCardsOnce = false;
        return jsonResponse({ success: false, detail: '加载失败原因' }, false, 503);
      }
      return jsonResponse(cardsHandler(new URL('http://x' + url)));
    }
    if (url.startsWith('/api/testclaw/product-library/cards/')) {
      const id = decodeURIComponent(url.split('/cards/')[1]);
      if (deferMode.detail) return deferCall(url);
      return jsonResponse(detailHandler(id));
    }
    return jsonResponse({ success: false, error: 'unexpected' }, false, 404);
  }));
  localStorage.clear();
  document.body.innerHTML = `
    <div id="page-experience-library">
      <button id="kb-tab-experience" class="kb-tab active" aria-pressed="true"></button>
      <button id="kb-tab-product" class="kb-tab" aria-pressed="false"></button>
      <section id="kb-panel-experience" style="display:block"></section>
      <section id="kb-panel-product" style="display:none"></section>
    </div>`;
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
});

async function mountPanel() {
  const w = mount(ProductLibraryPanel, { attachTo: document.body });
  await flushPromises();
  return w;
}

async function activateProduct(w: VueWrapper) {
  (w.vm as unknown as { activate: () => void }).activate();
  await flushPromises();
  await flushPromises();
  await flushPromises();
  return w;
}

function lastCardsRequest(): URL {
  const url = cardsRequests[cardsRequests.length - 1];
  return new URL('http://x' + url);
}

describe('ProductLibraryPanel · 激活与列表加载', () => {
  it('activate() 触发初始化，加载 overview + cards 并渲染面板', async () => {
    const w = await mountPanel();
    await activateProduct(w);

    expect(fetchCalls.map((c) => c.url)).toEqual([
      '/api/testclaw/product-library/overview',
      expect.stringContaining('/api/testclaw/product-library/cards?'),
    ]);
    expect(lastCardsRequest().toString()).toBe('http://x/api/testclaw/product-library/cards?page=1&limit=50');
    expect(w.find('#pl-head').text()).toBe(
      `r2026 · 2 张卡 · 构建于 ${new Date('2026-11-24T08:00:00Z').toLocaleString('zh-CN', { hour12: false })}`,
    );
    expect(w.text()).toContain('产品配置要点');
    expect(w.text()).toContain('第二张卡');
    expect(w.text()).toContain('配置');
    expect(w.text()).toContain('行为');
    expect(w.text()).toContain('存储');
    expect(w.text()).toContain('doc-a');
    expect(w.text()).toContain('+2');
    expect(w.find('.pl-pending').text()).toBe('待补充');
    expect(w.find('.n-data-table').exists()).toBe(true);
    w.unmount();
  });

  it('表格列内容居中（表头与单元格）', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const ths = [...document.querySelectorAll('.n-data-table th')] as HTMLElement[];
    expect(ths.length).toBeGreaterThan(0);
    for (const th of ths) expect(th.style.textAlign).toBe('center');
    const tds = [...document.querySelectorAll('.n-data-table td')] as HTMLElement[];
    expect(tds.length).toBeGreaterThan(0);
    for (const td of tds) expect(td.style.textAlign).toBe('center');
    w.unmount();
  });

  it('再次 activate 时刷新（不重复走初始化）；closeDetail 关闭已打开的抽屉', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const before = fetchCalls.length;
    await activateProduct(w);
    expect(fetchCalls.length).toBe(before + 2);
    expect(fetchCalls.slice(before).map((c) => c.url)).toEqual([
      '/api/testclaw/product-library/overview',
      expect.stringContaining('/api/testclaw/product-library/cards?'),
    ]);

    // 先真正打开详情抽屉（断言必须非恒真）
    (document.querySelector('.kb-card-title') as HTMLButtonElement).click();
    await flushPromises();
    await flushPromises();
    const drawer = document.getElementById('pl-drawer') as HTMLElement;
    expect(drawer.classList.contains('show')).toBe(true);
    expect(drawer.getAttribute('aria-hidden')).toBe('false');

    // closeDetail 关闭抽屉（保持抽屉打开状态由页面切换标签负责，见 KnowledgeLibraryPage 测试）
    (w.vm as unknown as { closeDetail: () => void }).closeDetail();
    await flushPromises();
    expect(drawer.classList.contains('show')).toBe(false);
    expect(drawer.getAttribute('aria-hidden')).toBe('true');
    expect(document.getElementById('pl-mask')?.classList.contains('show')).toBe(false);
    w.unmount();
  });

  it('reset() 后再次 activate 会重新初始化（overview + cards）', async () => {
    const showToast = vi.fn();
    (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast = showToast;
    const w = await mountPanel();
    await activateProduct(w);
    (document.querySelector('.kb-card-title') as HTMLButtonElement).click();
    await flushPromises();
    await flushPromises();
    expect(document.getElementById('pl-drawer')?.classList.contains('show')).toBe(true);

    (w.vm as unknown as { reset: () => void }).reset();
    await flushPromises();
    expect(document.getElementById('pl-drawer')?.classList.contains('show')).toBe(false);

    // 让 overview 失败：只有走 loadPage 重新初始化才会出现内联错误并清空表格，
    // 若误走 refresh 刷新路径则会 toast 并保留旧列表（用于区分初始化/刷新）。
    overviewResponse = { success: false, detail: '重新初始化失败' };
    const before = fetchCalls.length;
    await activateProduct(w);
    expect(fetchCalls.slice(before).map((c) => c.url)).toEqual(['/api/testclaw/product-library/overview']);
    expect(w.find('#pl-table').text()).toContain('产品知识库加载失败：重新初始化失败');
    expect(w.findAll('.kb-card-title')).toHaveLength(0);
    expect(showToast).not.toHaveBeenCalled();

    overviewResponse = OVERVIEW;
    const before2 = fetchCalls.length;
    await activateProduct(w);
    expect(fetchCalls.slice(before2).map((c) => c.url)).toEqual([
      '/api/testclaw/product-library/overview',
      expect.stringContaining('/api/testclaw/product-library/cards?'),
    ]);
    expect(w.findAll('.kb-card-title')).toHaveLength(2);
    w.unmount();
  });

  it('列表为空时分页显示“共 0 条”', async () => {
    overviewResponse = { ...OVERVIEW, card_count: 0 };
    cardsHandler = () => ({ success: true, revision: 'r2026', total: 0, page: 1, limit: 50, data: [] });
    const w = await mountPanel();
    await activateProduct(w);
    expect(document.querySelector('.n-data-table__pagination')?.textContent).toContain('共 0 条');
    expect(document.querySelectorAll('.kb-card-title')).toHaveLength(0);
    w.unmount();
  });

  it('同步失败（stale）显示警告，正常不显示', async () => {
    overviewResponse = { ...OVERVIEW, stale: true, sync_warning: '本地副本可能不是最新' };
    const originalHandler = cardsHandler;
    cardsHandler = (url) => ({ ...(originalHandler(url) as object), stale: true, sync_warning: '本地副本可能不是最新' });
    const w = await mountPanel();
    await activateProduct(w);
    expect(w.find('#pl-sync-warning').text()).toBe('⚠️ 本地副本可能不是最新');
    w.unmount();
  });

  it('overview 失败显示“产品知识库加载失败：原因”，不请求列表', async () => {
    overviewResponse = { success: false, detail: '概览不可用' };
    const w = await mountPanel();
    await activateProduct(w);
    expect(w.find('#pl-table').text()).toContain('产品知识库加载失败：概览不可用');
    expect(cardsRequests).toHaveLength(0);
    w.unmount();
  });
});

describe('ProductLibraryPanel · 分页、排序、筛选、搜索、列设置', () => {
  it('翻页与每页条数走服务端请求', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const page2 = [...document.querySelectorAll('.n-data-table__pagination .n-pagination-item')]
      .find((el) => el.textContent?.trim() === '2') as HTMLElement;
    expect(page2).toBeTruthy();
    page2.click();
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('page')).toBe('2');
    expect(lastCardsRequest().searchParams.get('limit')).toBe('50');

    const selection = document.querySelector('.n-data-table__pagination .n-base-selection') as HTMLElement;
    expect(selection).toBeTruthy();
    selection.click();
    await flushPromises();
    const option = [...document.querySelectorAll('.n-base-select-option')]
      .find((el) => el.textContent?.includes('100 条/页')) as HTMLElement;
    expect(option).toBeTruthy();
    option.click();
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('page')).toBe('1');
    expect(lastCardsRequest().searchParams.get('limit')).toBe('100');
    const saved = JSON.parse(localStorage.getItem('product_library_columns_state') || '{}');
    expect(saved.pageSize).toBe(100);
    expect(saved.currentPage).toBe(1);
    w.unmount();
  });

  it('当前页超出总页数时回退到最后一页并重新请求', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const page2 = [...document.querySelectorAll('.n-data-table__pagination .n-pagination-item')]
      .find((el) => el.textContent?.trim() === '2') as HTMLElement;
    expect(page2).toBeTruthy();
    page2.click();
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('page')).toBe('2');

    cardsHandler = (url) => ({
      success: true,
      revision: 'r2026',
      total: 10,
      page: Number(url.searchParams.get('page') || '1'),
      limit: Number(url.searchParams.get('limit') || '50'),
      data: [CARD_1],
    });
    const before = cardsRequests.length;
    (w.vm as unknown as { refresh: () => unknown }).refresh();
    await flushPromises();
    await flushPromises();
    await flushPromises();
    expect(cardsRequests.length).toBeGreaterThan(before + 1);
    expect(lastCardsRequest().searchParams.get('page')).toBe('1');
    const saved = JSON.parse(localStorage.getItem('product_library_columns_state') || '{}');
    expect(saved.currentPage).toBe(1);
    expect(document.querySelector('.n-data-table__pagination')?.textContent || '').toContain('共 10 条');
    expect(w.findAll('.kb-card-title')).toHaveLength(1);
    w.unmount();
  });

  it('产品列不提供排序和筛选；模块/种类列不提供排序但保留筛选', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const headerOf = (label: string) => [...document.querySelectorAll('.n-data-table th')]
      .find((th) => th.textContent?.trim().startsWith(label)) as HTMLElement;
    expect(headerOf('产品').querySelector('.n-data-table-sorter')).toBeNull();
    expect(headerOf('产品').querySelector('.n-data-table-filter')).toBeNull();
    expect(headerOf('模块').querySelector('.n-data-table-sorter')).toBeNull();
    expect(headerOf('模块').querySelector('.n-data-table-filter')).toBeTruthy();
    expect(headerOf('种类').querySelector('.n-data-table-sorter')).toBeNull();
    expect(headerOf('种类').querySelector('.n-data-table-filter')).toBeTruthy();
    expect(headerOf('标题').querySelector('.n-data-table-sorter')).toBeTruthy();
    expect(headerOf('批准时间').querySelector('.n-data-table-sorter')).toBeTruthy();
    w.unmount();
  });

  it('旧持久化里的产品筛选/排序会被忽略，只保留支持的筛选与排序', async () => {
    localStorage.setItem('product_library_columns_state', JSON.stringify({
      columnFilters: { product: ['hci'], module: ['storage'] },
      textSearch: '',
      currentPage: 1,
      pageSize: 50,
      sortColumn: 'product',
      sortDirection: 'desc',
    }));
    const w = await mountPanel();
    await activateProduct(w);
    expect(lastCardsRequest().searchParams.get('filters')).toBe(JSON.stringify({ module: ['storage'] }));
    expect(lastCardsRequest().searchParams.get('sort')).toBeNull();
    const chip = document.querySelector('.pl-filter-chips .n-tag') as HTMLElement;
    expect(chip?.textContent).toContain('模块：存储（2）');
    expect(chip?.textContent).not.toContain('产品');
    w.unmount();
  });

  it.each(['product', 'module', 'kind'])('旧持久化里的 %s 排序被忽略（不支持排序）', async (sortColumn) => {
    localStorage.setItem('product_library_columns_state', JSON.stringify({
      columnFilters: {},
      textSearch: '',
      currentPage: 1,
      pageSize: 50,
      sortColumn,
      sortDirection: 'desc',
    }));
    const w = await mountPanel();
    await activateProduct(w);
    expect(lastCardsRequest().searchParams.get('sort')).toBeNull();
    expect(lastCardsRequest().searchParams.get('order')).toBeNull();
    w.unmount();
  });

  it('排序：点击表头切换 asc/desc 并下推服务端', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const titleTh = [...document.querySelectorAll('.n-data-table th')]
      .find((th) => th.textContent?.includes('标题')) as HTMLElement;
    expect(titleTh).toBeTruthy();
    const sorter = titleTh.querySelector('.n-data-table-sorter') as HTMLElement;
    expect(sorter).toBeTruthy();
    const sorterClick = vi.spyOn(sorter, 'click');
    sorter.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(sorterClick).not.toHaveBeenCalled();
    expect(lastCardsRequest().searchParams.get('sort')).toBe('title');
    expect(lastCardsRequest().searchParams.get('order')).toBe('asc');

    const sorter2 = titleTh.querySelector('.n-data-table-sorter') as HTMLElement;
    sorter2.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('sort')).toBe('title');
    expect(lastCardsRequest().searchParams.get('order')).toBe('desc');

    const saved = JSON.parse(localStorage.getItem('product_library_columns_state') || '{}');
    expect(saved.sortColumn).toBe('title');
    expect(saved.sortDirection).toBe('desc');
    w.unmount();
  });

  it('列筛选确认后以 filters JSON 下推服务端并重置页码', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const kindTh = [...document.querySelectorAll('.n-data-table th')]
      .find((th) => th.textContent?.includes('种类')) as HTMLElement;
    const filterBtn = kindTh.querySelector('.n-data-table-filter') as HTMLElement;
    expect(filterBtn).toBeTruthy();
    filterBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();

    const popover = [...document.querySelectorAll('.n-popover')]
      .filter((p) => getComputedStyle(p).display !== 'none')
      .find((p) => p.textContent?.includes('配置（1）'));
    expect(popover).toBeTruthy();
    const checkbox = [...(popover as HTMLElement).querySelectorAll('.n-checkbox')]
      .find((c) => c.textContent?.includes('配置（1）')) as HTMLElement;
    expect(checkbox).toBeTruthy();
    checkbox.click();
    await flushPromises();
    const confirm = [...(popover as HTMLElement).querySelectorAll('button')]
      .find((b) => /确认|Confirm/i.test(b.textContent || '')) as HTMLButtonElement;
    expect(confirm).toBeTruthy();
    confirm.click();
    await flushPromises();
    await flushPromises();

    expect(lastCardsRequest().searchParams.get('filters')).toBe(JSON.stringify({ kind: ['configuration'] }));
    expect(lastCardsRequest().searchParams.get('page')).toBe('1');
    const saved = JSON.parse(localStorage.getItem('product_library_columns_state') || '{}');
    expect(saved.columnFilters).toEqual({ kind: ['configuration'] });

    // 已选筛选 chip：显示「列：标签」；点 × 移除该筛选并重新请求
    const chip = document.querySelector('.pl-filter-chips .n-tag') as HTMLElement;
    expect(chip?.textContent).toContain('种类：配置（1）');
    const closeIcon = chip.querySelector('.n-tag__close') as HTMLElement;
    expect(closeIcon).toBeTruthy();
    closeIcon.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('filters')).toBeNull();
    expect(JSON.parse(localStorage.getItem('product_library_columns_state') || '{}').columnFilters).toEqual({});
    expect(document.querySelector('.pl-filter-chips')).toBeNull();
    w.unmount();
  });

  it('搜索：输入 800ms 后下推搜索词，回车立即提交，“清除筛选”清空搜索/筛选/排序并重新请求', async () => {
    vi.useFakeTimers();
    const w = await mountPanel();
    await activateProduct(w);

    const input = document.querySelector('.pl-search-wrap input') as HTMLInputElement;
    expect(input).toBeTruthy();
    input.value = '存储';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('search')).toBeNull();
    await vi.advanceTimersByTimeAsync(800);
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('search')).toBe('存储');

    input.value = '节点';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('search')).toBe('节点');

    const clearBtn = [...document.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('清除筛选')) as HTMLButtonElement;
    expect(clearBtn).toBeTruthy();
    clearBtn.click();
    await flushPromises();
    await flushPromises();
    expect(lastCardsRequest().searchParams.get('search')).toBeNull();
    expect(lastCardsRequest().searchParams.get('sort')).toBeNull();
    expect(input.value).toBe('');
    w.unmount();
    vi.useRealTimers();
  });

  it('列设置隐藏“来源”列后不再渲染该列，并写入 product_library_columns', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    expect([...document.querySelectorAll('.n-data-table th')].some((th) => th.textContent?.includes('来源'))).toBe(true);
    const btn = [...document.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === '列设置') as HTMLButtonElement;
    btn.click();
    await flushPromises();
    const popover = [...document.querySelectorAll('.n-popover')]
      .filter((p) => getComputedStyle(p).display !== 'none')
      .find((p) => p.textContent?.includes('选择显示列'));
    expect(popover).toBeTruthy();
    const row = [...(popover as HTMLElement).querySelectorAll('.n-checkbox')]
      .find((c) => c.textContent?.trim() === '来源') as HTMLElement;
    row.click();
    await flushPromises();
    expect([...document.querySelectorAll('.n-data-table th')].some((th) => th.textContent?.includes('来源'))).toBe(false);
    expect(JSON.parse(localStorage.getItem('product_library_columns') || '{}')).toEqual({
      visible: ['product', 'module', 'title', 'kind', 'approved_at'],
      known: ['product', 'module', 'title', 'kind', 'source', 'approved_at'],
    });
    w.unmount();
  });

  it('refresh() 重新拉取 overview + cards', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const before = fetchCalls.length;
    (w.vm as unknown as { refresh: () => unknown }).refresh();
    await flushPromises();
    await flushPromises();
    expect(fetchCalls.length).toBe(before + 2);
    expect(fetchCalls.slice(before).map((c) => c.url)).toEqual([
      '/api/testclaw/product-library/overview',
      expect.stringContaining('/api/testclaw/product-library/cards?'),
    ]);
    w.unmount();
  });
});

describe('ProductLibraryPanel · 详情抽屉', () => {
  it('点击标题打开抽屉，渲染元信息、范围、陈述、引用、派生结论、缺口与原始 JSON；Esc 关闭并归还焦点', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const title = document.querySelector('.kb-card-title') as HTMLButtonElement;
    expect(title).toBeTruthy();
    expect(title.getAttribute('data-knowledge-id')).toBe('HCI-1001');
    title.click();
    await flushPromises();
    await flushPromises();

    expect(fetchCalls.some((c) => c.url === '/api/testclaw/product-library/cards/HCI-1001')).toBe(true);
    const drawer = document.getElementById('pl-drawer') as HTMLElement;
    expect(drawer.classList.contains('show')).toBe(true);
    expect(drawer.getAttribute('aria-hidden')).toBe('false');
    expect(document.getElementById('pl-mask')?.classList.contains('show')).toBe(true);
    expect(document.getElementById('pl-d-title')?.textContent).toBe('产品配置要点');
    expect(document.getElementById('pl-d-kid')?.textContent).toBe('HCI-1001');
    const body = document.getElementById('pl-d-body')?.textContent || '';
    expect(body).toContain('HCI');
    expect(body).toContain('基础 / 存储');
    expect(body).toContain('配置');
    expect(body).toContain('版本 7.0.3；版本形态 标准版');
    expect(body).toContain('检查存储配置版本');
    expect(body).toContain('1 段 · 白皮书原文');
    expect(body).toContain('p.1');
    expect(body).toContain('派生一条');
    expect(body).toContain('{"gap":1}');
    expect(body).toContain('"knowledge_id": "HCI-1001"');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(drawer.classList.contains('show')).toBe(false);
    expect(document.activeElement).toBe(title);
    w.unmount();
  });

  it('点击行空白处也能打开详情；点击遮罩关闭', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const row = document.querySelector('.n-data-table tbody tr') as HTMLElement;
    expect(row).toBeTruthy();
    const cell = row.querySelector('td') as HTMLElement;
    cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    await flushPromises();
    expect(document.getElementById('pl-drawer')?.classList.contains('show')).toBe(true);

    document.getElementById('pl-mask')?.click();
    await flushPromises();
    expect(document.getElementById('pl-drawer')?.classList.contains('show')).toBe(false);
    w.unmount();
  });

  it('详情请求失败显示加载失败原因', async () => {
    detailHandler = () => ({ success: false, error: 'CARD_NOT_FOUND' });
    const w = await mountPanel();
    await activateProduct(w);
    (document.querySelector('.kb-card-title') as HTMLButtonElement).click();
    await flushPromises();
    await flushPromises();
    expect(document.getElementById('pl-d-body')?.textContent).toContain('加载失败：CARD_NOT_FOUND');
    w.unmount();
  });
});

describe('ProductLibraryPanel · 错误路径', () => {
  it('列表接口失败时 toast 并清空列表', async () => {
    const showToast = vi.fn();
    (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast = showToast;
    failCardsOnce = true;
    const w = await mountPanel();
    await activateProduct(w);
    expect(showToast).toHaveBeenCalledWith('加载产品知识卡失败：加载失败原因', 'error');
    expect(w.findAll('.kb-card-title')).toHaveLength(0);
    w.unmount();
  });

  it('刷新（refresh）overview 失败时 toast 且保留当前列表', async () => {
    const showToast = vi.fn();
    (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast = showToast;
    const w = await mountPanel();
    await activateProduct(w);
    overviewResponse = { success: false, detail: '刷新挂了' };
    (w.vm as unknown as { refresh: () => unknown }).refresh();
    await flushPromises();
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('刷新产品知识库失败：刷新挂了', 'error');
    expect(w.findAll('.kb-card-title')).toHaveLength(2);
    w.unmount();
  });
});

describe('ProductLibraryPanel · 过期响应与并发', () => {
  it('列表过期响应被丢弃：只渲染最后一次请求的结果', async () => {
    deferMode.cards = true;
    const w = await mountPanel();
    await activateProduct(w);
    expect(pendingDeferred).toHaveLength(1);
    expect(cardsRequests).toHaveLength(1);

    const input = document.querySelector('.pl-search-wrap input') as HTMLInputElement;
    input.value = '一';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushPromises();
    expect(pendingDeferred).toHaveLength(2);

    input.value = '二';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flushPromises();
    expect(pendingDeferred).toHaveLength(3);

    // 先回最新请求（search=二），再回旧请求（search=一）
    pendingDeferred[2].resolve({
      success: true, revision: 'r2026', total: 1,
      data: [{ ...CARD_2, title: '最新搜索结果' }],
    });
    await flushPromises();
    await flushPromises();
    pendingDeferred[1].resolve({
      success: true, revision: 'r2026', total: 1,
      data: [{ ...CARD_1, title: '过期搜索结果' }],
    });
    await flushPromises();
    await flushPromises();
    expect(w.text()).toContain('最新搜索结果');
    expect(w.text()).not.toContain('过期搜索结果');
    w.unmount();
  });

  it('overview 过期响应被丢弃：destroy 后重新初始化以新响应为准', async () => {
    deferMode.overview = true;
    const w = await mountPanel();
    (w.vm as unknown as { activate: () => void }).activate();
    await flushPromises();
    expect(pendingDeferred).toHaveLength(1);

    (w.vm as unknown as { reset: () => void }).reset();
    await flushPromises();
    (w.vm as unknown as { activate: () => void }).activate();
    await flushPromises();
    expect(pendingDeferred).toHaveLength(2);

    pendingDeferred[1].resolve({ ...OVERVIEW, revision: 'revB' });
    await flushPromises();
    await flushPromises();
    pendingDeferred[0].resolve({ ...OVERVIEW, revision: 'revA' });
    await flushPromises();
    await flushPromises();
    expect(w.find('#pl-head').text()).toContain('revB');
    expect(w.find('#pl-head').text()).not.toContain('revA');
    expect(w.findAll('.kb-card-title')).toHaveLength(2);
    w.unmount();
  });

  it('并发 refresh 时旧 overview 响应被丢弃', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    deferMode.overview = true;
    const vm = w.vm as unknown as { refresh: () => Promise<void> };
    const p1 = vm.refresh();
    await flushPromises();
    const p2 = vm.refresh();
    await flushPromises();
    const overviewCalls = pendingDeferred.filter((d) => d.url === '/api/testclaw/product-library/overview');
    expect(overviewCalls).toHaveLength(2);
    const cardsBefore = cardsRequests.length;

    overviewCalls[1].resolve({ ...OVERVIEW, revision: 'revB' });
    await flushPromises();
    await flushPromises();
    expect(w.find('#pl-head').text()).toContain('revB');
    const cardsAfterB = cardsRequests.length;
    expect(cardsAfterB).toBe(cardsBefore + 1);

    overviewCalls[0].resolve({ ...OVERVIEW, revision: 'revA' });
    await Promise.all([p1, p2]);
    await flushPromises();
    await flushPromises();
    expect(w.find('#pl-head').text()).toContain('revB');
    expect(w.find('#pl-head').text()).not.toContain('revA');
    expect(cardsRequests.length).toBe(cardsAfterB);
    w.unmount();
  });

  it('卸载后 refresh 的 overview 响应不写回也不继续请求列表', async () => {
    const showToast = vi.fn();
    (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast = showToast;
    const w = await mountPanel();
    await activateProduct(w);
    deferMode.overview = true;
    const vm = w.vm as unknown as { refresh: () => Promise<void> };
    void vm.refresh();
    await flushPromises();
    const overviewCalls = pendingDeferred.filter((d) => d.url === '/api/testclaw/product-library/overview');
    expect(overviewCalls).toHaveLength(1);
    const cardsBefore = cardsRequests.length;
    w.unmount();
    overviewCalls[0].resolve({ ...OVERVIEW, revision: 'revAfterUnmount' });
    await flushPromises();
    await flushPromises();
    expect(cardsRequests.length).toBe(cardsBefore);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('快速切卡：旧详情响应晚到时不覆盖当前卡片', async () => {
    deferMode.detail = true;
    const w = await mountPanel();
    await activateProduct(w);
    const titles = document.querySelectorAll('.kb-card-title');
    (titles[0] as HTMLButtonElement).click();
    await flushPromises();
    (titles[1] as HTMLButtonElement).click();
    await flushPromises();
    expect(pendingDeferred).toHaveLength(2);

    // 第二张（当前选中）先返回，第一张（过期）后返回
    pendingDeferred[1].resolve({ success: true, revision: 'r2026', card: CARD_2 });
    await flushPromises();
    await flushPromises();
    expect(document.getElementById('pl-d-title')?.textContent).toBe('第二张卡');
    pendingDeferred[0].resolve({ success: true, revision: 'r2026', card: CARD_1 });
    await flushPromises();
    await flushPromises();
    expect(document.getElementById('pl-d-title')?.textContent).toBe('第二张卡');
    expect(document.getElementById('pl-d-kid')?.textContent).toBe('SCP-2001');
    expect(document.getElementById('pl-d-body')?.textContent).not.toContain('检查存储配置版本');
    w.unmount();
  });
});

describe('ProductLibraryPanel · 搜索 IME 与列设置边界', () => {
  it('IME 组合输入期间不发请求，compositionend 后 800ms 提交', async () => {
    vi.useFakeTimers();
    const w = await mountPanel();
    await activateProduct(w);
    const before = cardsRequests.length;
    const input = document.querySelector('.pl-search-wrap input') as HTMLInputElement;
    input.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    input.value = 'ce';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(1200);
    await flushPromises();
    expect(cardsRequests.length).toBe(before);
    expect(lastCardsRequest().searchParams.get('search')).toBeNull();

    // jsdom 里受控输入值会在上一步渲染时被重置，这里按真实浏览器在 compositionend 时
    // 携带组合结果（DOM value=ce）再触发结束事件。
    input.value = 'ce';
    input.dispatchEvent(new Event('compositionend', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(800);
    await flushPromises();
    await flushPromises();
    expect(cardsRequests.length).toBe(before + 1);
    expect(lastCardsRequest().searchParams.get('search')).toBe('ce');
    expect(input.value).toBe('ce');
    w.unmount();
    vi.useRealTimers();
  });

  it('列设置至少保留一列：隐藏到最后一列时保持该列并 toast 提示', async () => {
    const showToast = vi.fn();
    (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast = showToast;
    const w = await mountPanel();
    await activateProduct(w);
    const colBtn = [...document.querySelectorAll('button')]
      .find((b) => b.textContent?.trim() === '列设置') as HTMLButtonElement;
    colBtn.click();
    await flushPromises();

    const picker = () => [...document.querySelectorAll('.n-popover')]
      .filter((p) => getComputedStyle(p).display !== 'none')
      .find((p) => p.textContent?.includes('选择显示列')) as HTMLElement;
    for (const label of ['产品', '模块', '标题', '种类', '来源']) {
      const checkbox = [...picker().querySelectorAll('.n-checkbox')]
        .find((c) => c.textContent?.trim() === label) as HTMLElement;
      checkbox.click();
      await flushPromises();
    }
    expect([...document.querySelectorAll('.n-data-table th')].map((th) => th.textContent?.trim()))
      .toEqual([expect.stringContaining('批准时间')]);
    expect(JSON.parse(localStorage.getItem('product_library_columns') || '{}').visible).toEqual(['approved_at']);

    // 再取消最后一列：保持“批准时间”并提示
    const last = [...picker().querySelectorAll('.n-checkbox')]
      .find((c) => c.textContent?.trim() === '批准时间') as HTMLElement;
    last.click();
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('至少保留一列', 'info');
    expect([...document.querySelectorAll('.n-data-table th')].map((th) => th.textContent?.trim()))
      .toEqual([expect.stringContaining('批准时间')]);
    expect(JSON.parse(localStorage.getItem('product_library_columns') || '{}').visible).toEqual(['approved_at']);
    w.unmount();
  });

  it('抽屉关闭按钮可关闭抽屉并归还焦点', async () => {
    const w = await mountPanel();
    await activateProduct(w);
    const title = document.querySelector('.kb-card-title') as HTMLButtonElement;
    title.click();
    await flushPromises();
    await flushPromises();
    const drawer = document.getElementById('pl-drawer') as HTMLElement;
    expect(drawer.classList.contains('show')).toBe(true);

    const closeBtn = drawer.querySelector('.pl-drawer-head button') as HTMLButtonElement;
    expect(closeBtn).toBeTruthy();
    closeBtn.click();
    await flushPromises();
    expect(drawer.classList.contains('show')).toBe(false);
    expect(document.activeElement).toBe(title);
    w.unmount();
  });
});
