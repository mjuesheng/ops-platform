import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import SpecialCheckPage from './SpecialCheckPage.vue';
import SpecialCheckDetail from './SpecialCheckDetail.vue';

const ITEMS = [
  {
    id: 'SC-01', name: '检查项 1', description: '本地测试描述', envs: ['HCI'],
    types: ['稳定性'], deps: ['git'], scope: '节点',
  },
  {
    id: 'SC-02', name: '检查项 2', description: '另一个描述', envs: ['HCI', 'SCP'],
    types: ['可靠性'], deps: [], scope: 'all_nodes',
  },
  {
    id: 'SC-03', name: '检查项 3', description: '', envs: [], types: ['稳定性'], deps: ['git'], scope: 'master_ip',
  },
];

const DETAIL = {
  ...ITEMS[0],
  commands: '核对配置命令',
  expect: '检查通过',
  fetch: '从日志读取',
  download: '检查输出',
  timeout: 30,
  precheck: true,
  longRun: true,
  raw: { name: '检查项 1' },
};

let fetchMock: ReturnType<typeof vi.fn>;
let listCalls = 0;
let revision = 'e5f6ab12';

function response(data: unknown, ok = true) {
  return Promise.resolve({ ok, status: ok ? 200 : 500, json: async () => data });
}

beforeEach(() => {
  (HTMLElement.prototype as unknown as { scrollTo?: () => void }).scrollTo = () => undefined;
  listCalls = 0;
  revision = 'e5f6ab12';
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/testclaw/special-checks/sync') {
      expect(init?.method).toBe('POST');
      revision = 'e5f6ab99';
      return response({ success: true, revision, count: ITEMS.length });
    }
    if (url === '/api/testclaw/special-checks') {
      listCalls++;
      return response({
        success: true, items: ITEMS, revision, syncedAt: '2026-11-24T08:00:00Z',
      });
    }
    if (url === '/api/testclaw/special-checks/SC-01') {
      return response({ success: true, item: DETAIL });
    }
    return response({ success: false, error: 'not found' }, false);
  });
  vi.stubGlobal('fetch', fetchMock);
  (window as unknown as { history: unknown }).history;
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  localStorage.clear();
});

async function mountPage() {
  const w = mount(SpecialCheckPage, { attachTo: document.body });
  await flushPromises();
  await flushPromises();
  return w;
}

describe('SpecialCheckPage · 加载与列表', () => {
  it('加载列表并显示元信息与表格行', async () => {
    const w = await mountPage();
    expect(fetchMock).toHaveBeenCalledWith('/api/testclaw/special-checks', expect.objectContaining({ credentials: 'same-origin' }));
    expect(w.find('#sc-meta').text()).toContain('3 项检查');
    expect(w.find('#sc-meta').text()).toContain('e5f6ab1');
    expect(w.find('#sc-meta').text()).toContain('最近同步');
    expect(w.text()).toContain('SC-01');
    expect(w.text()).toContain('检查项 1');
    expect(w.text()).toContain('本地测试描述');
    expect(w.text()).toContain('HCI');
    expect(w.text()).toContain('稳定性');
    expect(w.text()).toContain('第 1–3 条，共 3 条');
    w.unmount();
  });

  it('序号列显示纯序号（无 #），列宽按定义分配，全部列居中（含名称/描述）', async () => {
    const w = await mountPage();
    const ths = [...document.querySelectorAll('#sc-table thead th')] as HTMLElement[];
    const th = (label: string) => ths.find((el) => el.textContent?.trim().startsWith(label)) as HTMLElement;
    // 表头对齐：全部居中
    for (const label of ['序号', '名称', '描述', '环境类型', '测试类型', '工具依赖', '执行范围', '操作']) {
      expect(th(label).style.textAlign, label).toBe('center');
    }

    // 列宽：按定义渲染到表头 colgroup，序号/操作窄、描述最宽
    const headerTable = (document.querySelector('#sc-table thead') as HTMLElement).closest('table') as HTMLTableElement;
    const cols = [...headerTable.querySelectorAll('colgroup col')]
      .map((col) => (col as HTMLElement).style.width);
    expect(cols).toEqual(['72px', '210px', '310px', '100px', '160px', '110px', '112px', '84px']);

    // 单元格：序号是纯序号（不带 #），所有列对齐与表头一致（居中）
    const row = document.querySelector('#sc-table tbody tr') as HTMLElement;
    const cells = [...row.querySelectorAll('td')] as HTMLElement[];
    expect(cells[0].textContent?.trim()).toBe('SC-01');
    expect(cells[0].textContent?.startsWith('#')).toBe(false);
    for (let i = 0; i < cells.length; i++) {
      expect(cells[i].style.textAlign, `列 ${i}`).toBe('center');
    }
    // 标签链路（环境/测试类型/工具依赖）为 flex 容器，需额外居中；
    // 名称/描述是纯文本，由 td 的 text-align:center 居中
    for (const idx of [3, 4, 5]) {
      const tags = cells[idx].querySelector('.sc-tags') as HTMLElement | null;
      if (tags) expect(tags.style.justifyContent).toBe('center');
    }
    w.unmount();
  });

  it('搜索框按名称/描述过滤，清除筛选恢复列表', async () => {
    const w = await mountPage();
    // 无筛选条件时不显示“清除筛选”
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(false);
    const input = w.find('input[aria-label="搜索列表"]');
    await input.setValue('SC-02');
    await flushPromises();
    expect(w.text()).toContain('检查项 2');
    expect(w.text()).not.toContain('检查项 1');

    const clear = w.findAll('button').find((b) => b.text().includes('清除筛选'))!;
    await clear.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('检查项 1');
    expect(w.text()).toContain('检查项 3');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(false);

    // 名称/描述不再有表头筛选，但顶部搜索仍能匹配名称与描述
    await input.setValue('检查项 3');
    await flushPromises();
    expect(w.text()).toContain('检查项 3');
    expect(w.text()).not.toContain('检查项 1');
    await input.setValue('另一个描述');
    await flushPromises();
    expect(w.text()).toContain('检查项 2');
    expect(w.text()).not.toContain('检查项 1');
    await input.setValue('');
    await flushPromises();
    expect(w.text()).toContain('检查项 1');
    expect(w.text()).toContain('检查项 3');
    w.unmount();
  });

  it('多选列筛选生效后显示“清除筛选”，清除后恢复列表并隐藏按钮', async () => {
    const w = await mountPage();
    const envTh = [...document.querySelectorAll('#sc-table thead th')]
      .find((th) => th.textContent?.trim().startsWith('环境类型')) as HTMLElement;
    (envTh.querySelector('.n-data-table-filter') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    const popover = [...document.querySelectorAll('.n-popover')]
      .filter((p) => (p as HTMLElement).style.display !== 'none' && (p.textContent || '').includes('SCP'))
      .pop() as HTMLElement;
    expect(popover).toBeTruthy();
    const checkbox = [...popover.querySelectorAll('.n-checkbox')]
      .find((c) => c.textContent?.trim() === 'SCP') as HTMLElement;
    expect(checkbox).toBeTruthy();
    checkbox.click();
    await flushPromises();
    const confirm = [...popover.querySelectorAll('button')]
      .find((b) => /确认|Confirm/i.test(b.textContent || '')) as HTMLButtonElement;
    expect(confirm).toBeTruthy();
    confirm.click();
    await flushPromises();
    expect(w.text()).toContain('检查项 2');
    expect(w.text()).not.toContain('检查项 1');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(true);

    const clear = w.findAll('button').find((b) => b.text().includes('清除筛选'))!;
    await clear.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('检查项 1');
    expect(w.text()).toContain('检查项 3');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(false);
    w.unmount();
  });

  it('表头：序号/名称/描述无筛选；执行范围无排序；环境/测试类型/工具依赖/执行范围为多选筛选', async () => {
    const w = await mountPage();
    const header = (label: string) => [...document.querySelectorAll('#sc-table thead th')]
      .find((th) => th.textContent?.trim().startsWith(label)) as HTMLElement;
    // 排序：仅序号、名称可排序；执行范围不再提供升降序
    expect(header('序号').querySelector('.n-data-table-sorter')).toBeTruthy();
    expect(header('名称').querySelector('.n-data-table-sorter')).toBeTruthy();
    expect(header('描述').querySelector('.n-data-table-sorter')).toBeNull();
    expect(header('执行范围').querySelector('.n-data-table-sorter')).toBeNull();
    // 筛选：名称/描述不再有表头筛选；环境/测试类型/工具依赖/执行范围为多选
    expect(header('序号').querySelector('.n-data-table-filter')).toBeNull();
    expect(header('名称').querySelector('.n-data-table-filter')).toBeNull();
    expect(header('描述').querySelector('.n-data-table-filter')).toBeNull();
    for (const label of ['环境类型', '测试类型', '工具依赖', '执行范围']) {
      expect(header(label).querySelector('.n-data-table-filter'), label).toBeTruthy();
    }
    expect(header('操作').querySelector('.n-data-table-filter')).toBeNull();
    expect(header('操作').querySelector('.n-data-table-sorter')).toBeNull();
    // 旧名称/描述文本筛选输入框已不存在（只剩顶部搜索框一个输入）
    expect(document.querySelector('input[aria-label="筛选名称"]')).toBeNull();
    expect(document.querySelector('input[aria-label="筛选描述"]')).toBeNull();
    w.unmount();
  });

  it('排序：首次点击升序，之后升序/降序切换，第三次仍为升序（不会进入取消态）', async () => {
    const w = await mountPage();
    const idTh = [...document.querySelectorAll('#sc-table thead th')]
      .find((th) => th.textContent?.trim().startsWith('序号')) as HTMLElement;
    const firstRow = () => document.querySelector('#sc-table tbody tr')?.textContent || '';
    const sorter = idTh.querySelector('.n-data-table-sorter') as HTMLElement;

    sorter.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(firstRow()).toContain('SC-01');
    (idTh.querySelector('.n-data-table-sorter') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(firstRow()).toContain('SC-03');
    (idTh.querySelector('.n-data-table-sorter') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(firstRow()).toContain('SC-01');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(true);

    // 清除筛选取消排序并隐藏按钮
    const clear = w.findAll('button').find((b) => b.text().includes('清除筛选'))!;
    await clear.trigger('click');
    await flushPromises();
    expect(firstRow()).toContain('SC-01');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(false);
    w.unmount();
  });

  it('搜索无结果时分页显示“共 0 条”，分页条显示“20 条/页”', async () => {
    const w = await mountPage();
    const paginationText = document.querySelector('.n-data-table__pagination')?.textContent || '';
    expect(paginationText).toContain('20 条/页');
    await w.find('input[aria-label="搜索列表"]').setValue('zzz-no-such');
    await flushPromises();
    const emptyPager = document.querySelector('.n-data-table__pagination')?.textContent || '';
    expect(emptyPager).toContain('共 0 条');
    expect(emptyPager).not.toContain('第 1–0 条');
    expect(document.querySelectorAll('#sc-table tbody tr').length).toBe(0);
    w.unmount();
  });

  it('列设置至少保留一列：全部取消时保留最后一列并提示', async () => {
    const showToast = vi.fn();
    (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast = showToast;
    const w = await mountPage();
    const colBtn = w.findAll('button').find((b) => b.text().trim() === '列设置')!;
    await colBtn.trigger('click');
    await flushPromises();
    const popover = [...document.querySelectorAll('.n-popover')]
      .find((p) => (p as HTMLElement).style.display !== 'none' && (p.textContent || '').includes('选择显示列')) as HTMLElement;
    expect(popover).toBeTruthy();
    for (const label of ['序号', '名称', '描述', '环境类型', '测试类型', '工具依赖', '执行范围']) {
      const cb = [...popover.querySelectorAll('.n-checkbox')]
        .find((c) => c.textContent?.trim() === label) as HTMLElement;
      expect(cb, label).toBeTruthy();
      cb.click();
      await flushPromises();
    }
    expect(showToast).toHaveBeenCalledWith('至少保留一列', 'info');
    // 仍保留一个数据列 + 操作列
    const headers = [...document.querySelectorAll('#sc-table thead th')].map((th) => th.textContent?.trim() || '');
    expect(headers.length).toBe(2);
    expect(headers[1]).toContain('操作');
    w.unmount();
  });

  it('同步配置先 POST /sync 再重新 GET 列表，并更新版本号', async () => {
    const w = await mountPage();
    expect(listCalls).toBe(1);
    const btn = w.findAll('button').find((b) => b.text().includes('同步配置'))!;
    await btn.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/testclaw/special-checks/sync' && c[1]?.method === 'POST')).toBe(true);
    expect(listCalls).toBe(2);
    expect(w.find('#sc-meta').text()).toContain('e5f6ab9');
    w.unmount();
  });

  it('deactivate 清空并关闭详情，activate 重新加载；卸载时清理 window.scOpenAiSession', async () => {
    const w = await mountPage();
    expect(listCalls).toBe(1);
    expect(typeof (window as unknown as { scOpenAiSession?: unknown }).scOpenAiSession).toBe('function');
    const detailBtn = w.findAll('button').find((b) => b.text().trim() === '详情')!;
    await detailBtn.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(document.querySelector('#sc-table tbody tr.sc-row-active')).toBeTruthy();

    window.dispatchEvent(new Event('special-check-deactivate'));
    await flushPromises();
    // 列表清空、详情关闭、不额外请求
    expect(document.querySelectorAll('#sc-table tbody tr').length).toBe(0);
    expect(document.querySelector('#sc-table tbody tr.sc-row-active')).toBeNull();
    expect(listCalls).toBe(1);

    window.dispatchEvent(new Event('special-check-activate'));
    await flushPromises();
    await flushPromises();
    expect(listCalls).toBe(2);
    expect(document.querySelectorAll('#sc-table tbody tr').length).toBe(3);

    w.unmount();
    expect((window as unknown as { scOpenAiSession?: unknown }).scOpenAiSession).toBeUndefined();
  });

  it('加载失败时在 meta 显示错误且加 sc-meta-error', async () => {
    fetchMock.mockImplementation(() => response({ success: false, error: 'boom' }, false));
    const w = await mountPage();
    const meta = w.find('#sc-meta');
    expect(meta.text()).toContain('加载失败：boom');
    expect(meta.classes()).toContain('sc-meta-error');
    w.unmount();
  });

  it('隐藏带筛选的列时清理筛选状态，列表恢复且“清除筛选”消失', async () => {
    const w = await mountPage();
    const envTh = [...document.querySelectorAll('#sc-table thead th')]
      .find((th) => th.textContent?.trim().startsWith('环境类型')) as HTMLElement;
    (envTh.querySelector('.n-data-table-filter') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    const popover = [...document.querySelectorAll('.n-popover')]
      .filter((p) => (p as HTMLElement).style.display !== 'none' && (p.textContent || '').includes('SCP'))
      .pop() as HTMLElement;
    const checkbox = [...popover.querySelectorAll('.n-checkbox')]
      .find((c) => c.textContent?.trim() === 'SCP') as HTMLElement;
    checkbox.click();
    await flushPromises();
    const confirm = [...popover.querySelectorAll('button')]
      .find((b) => /确认|Confirm/i.test(b.textContent || '')) as HTMLButtonElement;
    confirm.click();
    await flushPromises();
    expect(w.text()).not.toContain('检查项 1');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(true);

    const colBtn = w.findAll('button').find((b) => b.text().trim() === '列设置')!;
    await colBtn.trigger('click');
    await flushPromises();
    const picker = [...document.querySelectorAll('.n-popover')]
      .find((p) => (p as HTMLElement).style.display !== 'none' && (p.textContent || '').includes('选择显示列')) as HTMLElement;
    const envCb = [...picker.querySelectorAll('.n-checkbox')]
      .find((c) => c.textContent?.trim() === '环境类型') as HTMLElement;
    envCb.click();
    await flushPromises();

    expect(w.text()).toContain('检查项 1');
    expect(w.text()).toContain('检查项 2');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(false);
    w.unmount();
  });

  it('隐藏当前排序列时清理排序状态，“清除筛选”不再残留', async () => {
    const w = await mountPage();
    const nameTh = [...document.querySelectorAll('#sc-table thead th')]
      .find((th) => th.textContent?.trim().startsWith('名称')) as HTMLElement;
    (nameTh.querySelector('.n-data-table-sorter') as HTMLElement)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(true);

    const colBtn = w.findAll('button').find((b) => b.text().trim() === '列设置')!;
    await colBtn.trigger('click');
    await flushPromises();
    const picker = [...document.querySelectorAll('.n-popover')]
      .find((p) => (p as HTMLElement).style.display !== 'none' && (p.textContent || '').includes('选择显示列')) as HTMLElement;
    const nameCb = [...picker.querySelectorAll('.n-checkbox')]
      .find((c) => c.textContent?.trim() === '名称') as HTMLElement;
    nameCb.click();
    await flushPromises();

    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(false);
    w.unmount();
  });

  it('重载后页码复位到第 1 页，不残留越界页码与“清除筛选”', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({
      ...ITEMS[0],
      id: `SC-${String(i + 1).padStart(2, '0')}`,
      name: `检查项 ${i + 1}`,
    }));
    let current = many;
    fetchMock.mockImplementation((url: string) => {
      if (url === '/api/testclaw/special-checks') {
        return response({ success: true, items: current, revision, syncedAt: '2026-11-24T08:00:00Z' });
      }
      return response({ success: false, error: 'not found' }, false);
    });
    const w = await mountPage();
    const page2 = [...document.querySelectorAll('.n-pagination-item')]
      .find((el) => el.textContent?.trim() === '2') as HTMLElement;
    expect(page2).toBeTruthy();
    page2.click();
    await flushPromises();
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(true);

    current = ITEMS;
    window.dispatchEvent(new Event('special-check-activate'));
    await flushPromises();
    await flushPromises();
    const pager = document.querySelector('.n-data-table__pagination')?.textContent || '';
    expect(pager).toContain('第 1–3 条');
    expect(pager).not.toContain('第 21–');
    expect(w.findAll('button').some((b) => b.text().includes('清除筛选'))).toBe(false);
    w.unmount();
  });

  it('剪贴板降级复制失败时不提示已复制，并提示手动复制', async () => {
    const showToast = vi.fn();
    (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast = showToast;
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => false),
      configurable: true,
    });
    const w = await mountPage();
    const detailBtn = w.findAll('button').find((b) => b.text().trim() === '详情')!;
    await detailBtn.trigger('click');
    await flushPromises();
    await flushPromises();
    w.findComponent(SpecialCheckDetail).vm.$emit('copy', '核对配置命令', 'echo hi');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('复制失败，请手动选择内容复制', 'error');
    expect(w.findComponent(SpecialCheckDetail).props('copiedTitle')).toBe('');
    delete (document as unknown as { execCommand?: unknown }).execCommand;
    w.unmount();
  });
});

describe('SpecialCheckPage · 详情与 AI', () => {
  it('点击详情请求单项并打开详情抽屉，展示元信息/命令/原始配置', async () => {
    const w = await mountPage();
    const detailBtn = w.findAll('button').find((b) => b.text().trim() === '详情')!;
    expect(detailBtn).toBeTruthy();
    await detailBtn.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/testclaw/special-checks/SC-01')).toBe(true);
    const dialog = document.querySelector('#sc-detail') as HTMLElement;
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.textContent).toContain('SC-01');
    expect(dialog.textContent).toContain('检查项 1');
    expect(dialog.textContent).toContain('30 秒');
    expect(dialog.textContent).toContain('核对配置命令');
    expect(dialog.textContent).toContain('复制');
    expect(dialog.textContent).toContain('让 AI 修改此项');
    // 详情由 SpecialCheckDetail 组件渲染：naive NDescriptions 属性表 + NCard 代码块 + NCollapse 原始配置
    expect(dialog.querySelector('.sc-detail-head')).toBeTruthy();
    expect(dialog.querySelector('.sc-detail-title')).toBeTruthy();
    expect(dialog.querySelector('.sc-id-badge')?.textContent?.trim()).toBe('序号 SC-01');
    expect(dialog.querySelector('.n-tag')).toBeNull();
    expect(dialog.querySelector('.sc-detail-name')?.textContent).toBe('检查项 1');
    expect(dialog.querySelectorAll('.n-descriptions-table-header').length).toBe(9);
    expect(dialog.querySelectorAll('.n-descriptions-table-content').length).toBe(9);
    const cards = dialog.querySelectorAll('.n-card.sc-section');
    expect(cards.length).toBe(4);
    expect(dialog.querySelectorAll('.sc-copy').length).toBe(4);
    // 原始配置默认收起，展开后显示 JSON
    (dialog.querySelector('.sc-raw .n-collapse-item__header-main') as HTMLElement).click();
    await flushPromises();
    expect(dialog.textContent).toContain('"name": "检查项 1"');
    // 当前打开详情的行高亮
    expect(document.querySelector('#sc-table tbody tr.sc-row-active')?.textContent).toContain('SC-01');
    w.unmount();
  });

  it('让 AI 修改按钮通过 window.open 打开带技能提示的链接', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const w = await mountPage();
    const btn = w.findAll('button').find((b) => b.text().includes('让 AI 修改专项检查'))!;
    await btn.trigger('click');
    expect(openSpy).toHaveBeenCalledTimes(1);
    const url = String(openSpy.mock.calls[0][0]);
    expect(url.startsWith('#ai-assistant?')).toBe(true);
    const query = new URLSearchParams(url.split('?')[1]);
    expect(query.get('tab')).toBe('runtime');
    expect(query.get('src')).toBe('sc');
    expect(query.get('prompt')).toContain('ops-special-check-manage');
    expect(query.get('prompt')).toContain('请先说明要修改哪一项');
    expect(typeof (window as unknown as { scOpenAiSession?: unknown }).scOpenAiSession).toBe('function');
    w.unmount();
  });
});
