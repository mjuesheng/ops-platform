/**
 * 凭据管理标签（GitLabTab）DOM 契约测试。
 * 覆盖原 credential_display / credential_http_verify 中的前端断言：
 * 列定义覆盖地址/名称/服务/权限/验证结论与身份、行内操作齐备（查看/重验/换/删除）、
 * 非本人凭据不显示操作、添加区在表格上方、权限列展示 write_check 结论。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';

vi.mock('naive-ui', async () => {
  const { defineComponent: dc, h: vh } = await import('vue');
  return {
    NButton: dc({
      name: 'NButton',
      props: { type: { type: String, default: '' }, size: { type: String, default: '' }, loading: Boolean },
      setup(_, { slots, attrs }) {
        return () => vh('button', { ...attrs, class: ['n-button', attrs.class] }, slots.default?.());
      },
    }),
    NDataTable: dc({
      name: 'NDataTable',
      props: { columns: { type: Array, required: true }, data: { type: Array, required: true } },
      setup(props) {
        return () =>
          vh('div', { class: 'mock-data-table' }, [
            vh(
              'div',
              { class: 'mock-thead' },
              (props.columns as { title: string }[]).map((c) => vh('span', { class: 'mock-th' }, c.title)),
            ),
            ...(props.data as Record<string, unknown>[]).map((row, i) =>
              vh(
                'div',
                { class: 'mock-row', key: i },
                (props.columns as { title: string; render?: (r: unknown) => unknown }[]).map((c) =>
                  vh('span', { class: 'mock-td' }, c.render ? (c.render(row) as never) : String(row[c.title] || '')),
                ),
              ),
            ),
          ]);
      },
    }),
    NInput: dc({
      name: 'NInput',
      props: { value: { type: String, default: '' } },
      setup(_, { attrs }) {
        return () => vh('input', { ...attrs });
      },
    }),
    NModal: dc({
      name: 'NModal',
      props: { show: Boolean },
      setup(_, { slots }) {
        return () => vh('div', { class: 'mock-modal' }, slots.default?.());
      },
    }),
  };
});

const api = vi.hoisted(() => ({
  listCredentials: vi.fn(),
  verifyCredential: vi.fn(),
  getCredentialSecret: vi.fn(),
  saveCredential: vi.fn(),
  deleteCredential: vi.fn(),
}));
vi.mock('../../api/settings', () => api);

import GitLabTab from './GitLabTab.vue';

const toastMock = vi.fn();
let wrapper: VueWrapper | null = null;

async function reload(): Promise<void> {
  await (wrapper as unknown as { vm: { reload: () => Promise<void> } }).vm.reload();
  await flushPromises();
}

const GITEA = 'https://git.sangfor.com';
const TROUBLE = 'https://collect.sangfor.com';

const rows = [
  {
    id: 1, provider: 'gitlab', host: GITEA, label: 'default',
    scope: 'read', write_check: 'repo_permissions', checked_at: '2026-12-01',
    mine: true, verifiable: true,
  },
  {
    id: 2, provider: 'collect', host: TROUBLE, label: 'ops',
    write_check: 'not_applicable', checked_at: '2026-12-01',
    mine: true, verifiable: true,
  },
  {
    id: 3, provider: 'gitlab', host: GITEA, label: 'shared',
    write_check: 'git_probe', checked_at: '2026-12-01', mine: false, verifiable: true,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  window.showToast = toastMock;
  window.confirm = vi.fn(() => true) as unknown as typeof window.confirm;
  api.listCredentials.mockResolvedValue({ success: true, credentials: rows });
  api.verifyCredential.mockResolvedValue({ success: true, ok: true, can_write: false, write_check: 'repo_permissions' });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('凭据列表表格', () => {
  it('列定义覆盖地址/名称/服务/权限/验证结论 / 身份/操作', async () => {
    wrapper = mount(GitLabTab);
    await reload();
    const titles = wrapper.findAll('.mock-th').map((n) => n.text());
    expect(titles).toEqual(['地址', '名称', '服务', '权限', '验证结论 / 身份', '操作']);
  });

  it('行内操作齐备：查看 / 重验 / 换 / 删除；非本人凭据不给操作', async () => {
    wrapper = mount(GitLabTab);
    await reload();
    const rowEls = wrapper.findAll('.mock-row');
    const ownTexts = rowEls[0].findAll('.mock-td')[5].findAll('button').map((b) => b.text());
    expect(ownTexts).toEqual(['查看', '重验', '换', '删除']);
    const sharedOps = rowEls[2].findAll('.mock-td')[5].text();
    expect(sharedOps).toBe('');
  });

  it('权限列按 write_check 与 scope 展示：只读 / 不涉及 / 未测（缺少仓库或字段）', async () => {
    wrapper = mount(GitLabTab);
    await reload();
    const rowEls = wrapper.findAll('.mock-row');
    expect(rowEls[0].findAll('.mock-td')[3].text()).toBe('只读');
    expect(rowEls[1].findAll('.mock-td')[3].text()).toBe('不涉及');
    expect(rowEls[2].findAll('.mock-td')[3].text()).toBe('未测（缺仓库）');
  });

  it('服务列标签使用语义色类名而非 CSS 变量原值', async () => {
    const extra = {
      id: 4, provider: 'gitlab', host: 'http://gitea.internal', label: 'legacy',
      scope: 'read', write_check: 'git_probe', mine: true, is_default: true, enabled: false,
    };
    api.listCredentials.mockResolvedValue({ success: true, credentials: [rows[0], rows[2], extra] });
    wrapper = mount(GitLabTab);
    await reload();
    const rowEls = wrapper.findAll('.mock-row');
    const toneOf = (i: number) =>
      rowEls[i]
        .findAll('.mock-td')[2]
        .findAll('.cred-service span')
        .filter((n) => !n.classes().includes('cred-sep'))
        .map((n) => n.classes().find((c) => c.startsWith('cred-tone-')));
    expect(toneOf(0)).toEqual(['cred-tone-green', 'cred-tone-muted']);
    expect(toneOf(1)).toEqual(['cred-tone-green', 'cred-tone-yellow']);
    expect(toneOf(2)).toEqual([
      'cred-tone-green',
      'cred-tone-muted',
      'cred-tone-green',
      'cred-tone-yellow',
      'cred-tone-red',
    ]);
    expect(wrapper.html()).not.toContain('cred-tone-var');
  });

  it('添加区位于表格上方，且仍在凭据卡片内', async () => {
    wrapper = mount(GitLabTab);
    await reload();
    const card = wrapper.get('.cred-card');
    const html = card.html();
    expect(html.indexOf('id="new-cred-provider"')).toBeGreaterThan(-1);
    expect(html.indexOf('id="new-cred-provider"')).toBeLessThan(html.indexOf('id="gitlab-tokens-list"'));
    expect(wrapper.find('#gitlab-tokens-list').exists()).toBe(true);
    expect(wrapper.find('#new-gitlab-domain').exists()).toBe(true);
    expect(wrapper.find('#new-gitlab-label').exists()).toBe(true);
    expect(wrapper.find('#new-gitlab-token').exists()).toBe(true);
    expect(wrapper.find('#new-gitlab-default').exists()).toBe(true);
  });

  it('加载失败时显示错误，不渲染表格', async () => {
    api.listCredentials.mockRejectedValue(new Error('网络错误'));
    wrapper = mount(GitLabTab);
    await reload();
    expect(wrapper.get('.cred-load-error').text()).toContain('加载失败：网络错误');
    expect(wrapper.find('#gitlab-tokens-list').exists()).toBe(false);
  });
});
