import { afterEach, describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import SpecialCheckDetail from './SpecialCheckDetail.vue';
import type { CheckItem } from './specialCheckModel';

const ITEM: CheckItem = {
  id: 'SC-01',
  name: '检查项 1',
  description: '本地测试描述',
  envs: ['HCI'],
  types: ['稳定性'],
  deps: ['git'],
  scope: '节点',
  versions: ['V1'],
  timeout: 30,
  precheck: true,
  longRun: true,
  commands: '核对配置命令',
  expect: '检查通过',
  fetch: '从日志读取',
  download: '检查输出',
  raw: { name: '检查项 1' },
};

let wrapper: ReturnType<typeof mount> | null = null;

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('SpecialCheckDetail', () => {
  it('加载中：显示状态文案与加载动画', () => {
    wrapper = mount(SpecialCheckDetail, {
      props: { item: null, loading: true, error: '', copiedTitle: '' },
    });
    const dialog = wrapper.find('#sc-detail');
    expect(dialog.attributes('role')).toBe('dialog');
    expect(dialog.attributes('aria-label')).toBe('检查项详情');
    expect(dialog.find('[role="status"]').text()).toContain('正在加载检查项…');
    expect(dialog.find('.n-spin').exists()).toBe(true);
    expect(dialog.find('.sc-detail-head').exists()).toBe(false);
  });

  it('加载失败：显示可读错误（role=alert）', () => {
    wrapper = mount(SpecialCheckDetail, {
      props: { item: null, loading: false, error: 'CARD_NOT_FOUND', copiedTitle: '' },
    });
    const alert = wrapper.find('[role="alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toBe('加载失败：CARD_NOT_FOUND');
    expect(wrapper.find('.sc-detail-head').exists()).toBe(false);
  });

  it('详情内容：标题、9 项属性表、4 个代码块与原始配置', async () => {
    wrapper = mount(SpecialCheckDetail, {
      props: { item: ITEM, loading: false, error: '', copiedTitle: '' },
    });
    const root = wrapper.find('#sc-detail');
    expect(root.find('.sc-detail-head').exists()).toBe(true);
    const badge = root.find('.sc-id-badge');
    expect(badge.text()).toBe('序号 SC-01');
    expect(badge.text().startsWith('#')).toBe(false);
    // 纯文本序号（naive NText），不再用会显示灰块的 NTag
    expect(badge.classes()).toContain('n-text');
    expect(badge.classes()).not.toContain('n-tag');
    expect(root.find('.n-tag').exists()).toBe(false);
    expect(root.find('.sc-detail-name').text()).toBe('检查项 1');
    expect(root.find('.sc-detail-desc').text()).toBe('本地测试描述');
    expect(root.find('.sc-attributes h3').text()).toBe('适用属性');
    // NDescriptions 属性表：9 个标签与对应值
    const descriptions = root.find('.sc-meta-grid');
    expect(descriptions.classes()).toContain('n-descriptions');
    const text = descriptions.text();
    for (const label of ['环境类型', '测试类型', '工具依赖', '执行范围', '适用版本', '超时', '前置检测', '可靠性测试期间', '长时运行']) {
      expect(text).toContain(label);
    }
    expect(text).toContain('HCI');
    expect(text).toContain('30 秒');
    expect(text).toContain('是');
    expect(text).toContain('跳过');
    // 3 列布局：第 1 行是隐藏测量行，之后每项是「表头行 + 内容行」，每行 3 个单元格
    const descRows = root.element.querySelectorAll('.n-descriptions-table tr');
    expect(descRows.length).toBe(7);
    expect(descRows[1].children).toHaveLength(3);
    expect(descRows[1].children[0].tagName).toBe('TH');
    expect(descRows[2].children).toHaveLength(3);
    expect(descRows[2].children[0].tagName).toBe('TD');
    // 4 个代码块（NCard）
    const sections = root.findAll('.sc-section');
    expect(sections).toHaveLength(4);
    expect(sections.map((s) => s.find('.n-card-header__main').text())).toEqual([
      '检查命令', '通过条件', '获取方式', '输出文件下载定界符',
    ]);
    expect(sections[0].find('.sc-pre').text()).toBe('核对配置命令');
    // 原始配置默认收起；展开后可见 JSON
    const collapseHeader = root.find('.sc-raw .n-collapse-item__header-main');
    expect(collapseHeader.exists()).toBe(true);
    expect(collapseHeader.text()).toContain('原始配置');
    await collapseHeader.trigger('click');
    await flushPromises();
    expect(root.find('.sc-raw .sc-pre').text()).toContain('"name": "检查项 1"');
  });

  it('复制按钮触发 copy 事件并按 copiedTitle 切换“已复制”；AI 按钮触发 ai 事件', async () => {
    wrapper = mount(SpecialCheckDetail, {
      props: { item: ITEM, loading: false, error: '', copiedTitle: '' },
    });
    const copyBtn = wrapper.find('button[aria-label="复制检查命令"]');
    expect(copyBtn.exists()).toBe(true);
    expect(copyBtn.text()).toBe('复制');
    await copyBtn.trigger('click');
    expect(wrapper.emitted('copy')).toEqual([['检查命令', '核对配置命令']]);

    await wrapper.setProps({ copiedTitle: '检查命令' });
    expect(wrapper.find('button[aria-label="复制检查命令"]').text()).toBe('已复制');

    const aiBtn = wrapper.findAll('button').find((b) => b.text() === '让 AI 修改此项')!;
    expect(aiBtn).toBeTruthy();
    await aiBtn.trigger('click');
    expect(wrapper.emitted('ai')).toHaveLength(1);
  });

  it('无名称时回退为“(未命名检查项)”，无描述时不显示描述行', () => {
    wrapper = mount(SpecialCheckDetail, {
      props: { item: { id: 'SC-09' }, loading: false, error: '', copiedTitle: '' },
    });
    expect(wrapper.find('.sc-detail-name').text()).toBe('(未命名检查项)');
    expect(wrapper.find('.sc-detail-desc').exists()).toBe(false);
    expect(wrapper.findAll('.sc-section')).toHaveLength(0);
  });
});
