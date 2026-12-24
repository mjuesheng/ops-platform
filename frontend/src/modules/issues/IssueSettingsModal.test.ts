/**
 * 问题管理设置弹窗测试（IssueSettingsModal.vue）。
 * 覆盖：不限管理员可编辑保存、责任田标签以标签样式展示与新增/编辑/删除、仓库地址完整展示、标签位于第二行。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';
import IssueSettingsModal from './IssueSettingsModal.vue';
import type { TeamSettings } from '../../api/issues';

const mocks = vi.hoisted(() => ({
  saveTeamSettings: vi.fn(),
  messageSuccess: vi.fn(),
  messageWarning: vi.fn(),
  messageError: vi.fn(),
}));

vi.mock('../../api/issues', () => ({
  saveTeamSettings: mocks.saveTeamSettings,
}));

vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>();
  const NModalStub = defineComponent({
    name: 'NModalStub',
    props: { show: { type: Boolean, default: false } },
    setup(props, { slots }) {
      return () => (props.show ? h('div', { class: 'n-modal-body-stub' }, slots.default?.()) : null);
    },
  });
  return {
    ...actual,
    NModal: NModalStub,
    useMessage: () => ({
      success: mocks.messageSuccess,
      warning: mocks.messageWarning,
      error: mocks.messageError,
    }),
  };
});

const REPO_PROJECT = 'https://git.example.com/group/dfx-project-with-a-rather-long-name';

function makeSettings(overrides: Partial<TeamSettings> = {}): TeamSettings {
  return {
    success: true,
    canEdit: false,
    members: [{ code: '52253', name: '张三', gitlab_username: 'zhangsan' }],
    repos: [{ name: 'DFX测试问题', project: REPO_PROJECT, description: '说明' }],
    responsibility: [
      {
        l1: 'VT团队',
        l2: '平台团队',
        owner: '李静',
        repo: REPO_PROJECT,
        tags: ['集群升级', '主控'],
      },
    ],
    ...overrides,
  };
}

type Wrapper = ReturnType<typeof mount>;

async function openModal(settings: TeamSettings = makeSettings()): Promise<Wrapper> {
  const wrapper = mount(IssueSettingsModal, {
    props: { show: false, settings },
    attachTo: document.body,
  });
  await wrapper.setProps({ show: true });
  await nextTick();
  return wrapper;
}

async function switchToResponsibility(wrapper: Wrapper): Promise<void> {
  const tab = wrapper.findAll('.n-tabs-tab').find((item) => item.text().includes('责任田'));
  expect(tab).toBeTruthy();
  await tab!.trigger('click');
  await nextTick();
}

function tagTexts(wrapper: Wrapper): string[] {
  return wrapper.findAll('.issues-resp-tag').map((item) => item.text().trim());
}

afterEach(() => {
  vi.clearAllMocks();
  document.body.innerHTML = '';
});

describe('问题管理设置弹窗', () => {
  it('打开后展示人员、仓库、责任田三个页签', async () => {
    const wrapper = await openModal();
    const tabsText = wrapper.findAll('.n-tabs-tab').map((item) => item.text()).join('|');
    expect(tabsText).toContain('人员（1）');
    expect(tabsText).toContain('仓库（1）');
    expect(tabsText).toContain('责任田（1）');
    const inputValues = wrapper.findAll('.n-data-table-td input').map((item) => (item.element as HTMLInputElement).value);
    expect(inputValues).toContain('52253');
    expect(inputValues).toContain('张三');
    wrapper.unmount();
  });

  it('责任田页签以标签样式展示标签，仓库地址完整展示且标签在第二行', async () => {
    const wrapper = await openModal();
    await switchToResponsibility(wrapper);

    const row = wrapper.find('.issues-resp-row');
    expect(row.exists()).toBe(true);
    expect(tagTexts(wrapper)).toEqual(['集群升级', '主控']);
    // naive-ui NTag：带 n-tag 类名与 closable 关闭入口
    const firstTag = wrapper.find('.issues-resp-tag');
    expect(firstTag.classes()).toContain('n-tag');
    expect(firstTag.find('.n-tag__close').exists()).toBe(true);

    // 仓库地址完整展示（选中项文本与 title 属性）
    const repoSelect = wrapper.find('.issues-resp-repo');
    expect(repoSelect.text()).toContain(REPO_PROJECT);
    expect(repoSelect.attributes('title')).toBe(REPO_PROJECT);

    // 第一行只放团队/责任人/仓库，标签单独在第二行容器
    const mainRow = wrapper.find('.issues-resp-main');
    expect(mainRow.find('.issues-resp-tags').exists()).toBe(false);
    expect(wrapper.find('.issues-resp-tags-line .issues-resp-tags').exists()).toBe(true);
    wrapper.unmount();
  });

  it('点击标签进入编辑，回车保存修改并校验重复与长度', async () => {
    const wrapper = await openModal();
    await switchToResponsibility(wrapper);

    await wrapper.findAll('.issues-resp-tag')[0].trigger('click');
    await nextTick();
    const editInput = wrapper.find('.issues-resp-tag-edit input');
    expect(editInput.exists()).toBe(true);
    expect((editInput.element as HTMLInputElement).value).toBe('集群升级');

    // 改成已存在的标签 → 提示且不改动
    await editInput.setValue('主控');
    await editInput.trigger('keyup', { key: 'Enter' });
    await nextTick();
    expect(mocks.messageWarning).toHaveBeenCalledWith('标签已存在');
    expect(tagTexts(wrapper)).toEqual(['主控']);
    expect(wrapper.find('.issues-resp-tag-edit').exists()).toBe(true);

    // 超长标签 → 提示
    await editInput.setValue('a'.repeat(33));
    await editInput.trigger('keyup', { key: 'Enter' });
    await nextTick();
    expect(mocks.messageWarning).toHaveBeenCalledWith('标签过长（最多 32 个字符）');

    // 正常修改
    await editInput.setValue('集群升级2');
    await editInput.trigger('keyup', { key: 'Enter' });
    await nextTick();
    expect(wrapper.find('.issues-resp-tag-edit').exists()).toBe(false);
    expect(tagTexts(wrapper)).toEqual(['集群升级2', '主控']);
    wrapper.unmount();
  });

  it('输入新标签回车添加，点击标签关闭按钮删除', async () => {
    const wrapper = await openModal();
    await switchToResponsibility(wrapper);

    const addInput = wrapper.find('.issues-resp-tag-add input');
    await addInput.setValue('bug');
    await addInput.trigger('keyup', { key: 'Enter' });
    await nextTick();
    expect(tagTexts(wrapper)).toEqual(['集群升级', '主控', 'bug']);
    expect((addInput.element as HTMLInputElement).value).toBe('');

    // 重复添加 → 提示
    await addInput.setValue('BUG');
    await addInput.trigger('keyup', { key: 'Enter' });
    await nextTick();
    expect(mocks.messageWarning).toHaveBeenCalledWith('标签已存在');

    // 关闭按钮删除「bug」标签
    const bugTag = wrapper.findAll('.issues-resp-tag').find((item) => item.text().trim() === 'bug');
    expect(bugTag).toBeTruthy();
    await bugTag!.find('.n-tag__close').trigger('click');
    await nextTick();
    expect(tagTexts(wrapper)).toEqual(['集群升级', '主控']);
    wrapper.unmount();
  });

  it('settings.canEdit 为 false 时也可编辑并保存，保存 payload 携带标签数组', async () => {
    const payload = makeSettings();
    mocks.saveTeamSettings.mockResolvedValue(payload);
    const wrapper = await openModal(makeSettings({ canEdit: false }));
    await switchToResponsibility(wrapper);

    const addInput = wrapper.find('.issues-resp-tag-add input');
    await addInput.setValue('新标签');
    await addInput.trigger('keyup', { key: 'Enter' });
    await nextTick();

    const saveButton = wrapper.findAll('button').find((item) => item.text().trim() === '保存');
    expect(saveButton).toBeTruthy();
    expect(saveButton!.attributes('disabled')).toBeUndefined();
    await saveButton!.trigger('click');
    await flushPromises();

    expect(mocks.saveTeamSettings).toHaveBeenCalledTimes(1);
    expect(mocks.saveTeamSettings).toHaveBeenCalledWith({
      members: [{ code: '52253', name: '张三', gitlab_username: 'zhangsan' }],
      repos: [{ name: 'DFX测试问题', project: REPO_PROJECT, description: '说明' }],
      responsibility: [
        {
          l1: 'VT团队',
          l2: '平台团队',
          owner: '李静',
          repo: REPO_PROJECT,
          tags: ['集群升级', '主控', '新标签'],
        },
      ],
    });
    expect(wrapper.emitted('saved')).toBeTruthy();
    wrapper.unmount();
  });
});
