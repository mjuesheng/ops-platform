import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * issue-shared.js 共享 Issue 弹窗逻辑单测。
 * 该脚本是 legacy 全局脚本（app.html 直接引用），此处用 jsdom 全局求值后按真实 DOM 断言，
 * 覆盖打开弹窗、GitLab 配置加载、提交成功/Token 弹窗/失败回退与日志/失败记录回写。
 */

const scriptPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../Web_UI/pages/issue-shared.js',
);
const issueScript = fs.readFileSync(scriptPath, 'utf8');

interface IssueSharedApiStub {
  get: ReturnType<typeof vi.fn>;
  updateFailure: ReturnType<typeof vi.fn>;
}

interface IssueSharedGlobals {
  api: IssueSharedApiStub;
  showToast: ReturnType<typeof vi.fn>;
  resolveCredentialFromServer: ReturnType<typeof vi.fn>;
  saveCredentialToServer: ReturnType<typeof vi.fn>;
  closeIssueModal: ReturnType<typeof vi.fn>;
  closeTokenModal: ReturnType<typeof vi.fn>;
  loadTestSuiteData: ReturnType<typeof vi.fn>;
  filterLogDetailLogs: ReturnType<typeof vi.fn>;
  fetchMock: ReturnType<typeof vi.fn>;
}

function inputValue(id: string): string {
  return (document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement).value;
}

function setupDom(): void {
  document.body.innerHTML = `
    <div id="issue-modal"></div>
    <input id="issue-source-type" />
    <input id="issue-failure-id" />
    <input id="issue-title" />
    <textarea id="issue-description"></textarea>
    <input id="issue-base-url" />
    <input id="issue-project" />
    <input id="issue-assignee" />
    <input id="issue-labels" />
    <input id="issue-notify-assignee" type="checkbox" />
    <button id="issue-submit-btn"></button>
    <div id="token-modal"></div>
    <span id="token-domain"></span>
    <input id="token-url" />
    <input id="token-input" />
  `;
}

function setIssueConfig(values: {
  baseUrl?: string;
  project?: string;
  assignee?: string;
  labels?: string;
  title?: string;
  description?: string;
  notify?: boolean;
  failureId?: string;
  sourceType?: string;
}): void {
  if (values.baseUrl !== undefined) (document.getElementById('issue-base-url') as HTMLInputElement).value = values.baseUrl;
  if (values.project !== undefined) (document.getElementById('issue-project') as HTMLInputElement).value = values.project;
  if (values.assignee !== undefined) (document.getElementById('issue-assignee') as HTMLInputElement).value = values.assignee;
  if (values.labels !== undefined) (document.getElementById('issue-labels') as HTMLInputElement).value = values.labels;
  if (values.title !== undefined) (document.getElementById('issue-title') as HTMLInputElement).value = values.title;
  if (values.description !== undefined) {
    (document.getElementById('issue-description') as HTMLTextAreaElement).value = values.description;
  }
  if (values.notify !== undefined) (document.getElementById('issue-notify-assignee') as HTMLInputElement).checked = values.notify;
  if (values.failureId !== undefined) (document.getElementById('issue-failure-id') as HTMLInputElement).value = values.failureId;
  if (values.sourceType !== undefined) (document.getElementById('issue-source-type') as HTMLInputElement).value = values.sourceType;
}

function createResponse(
  ok: boolean,
  payload: unknown,
  status = ok ? 200 : 400,
  contentType = 'application/json',
): Response {
  return {
    ok,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    json: async () => payload,
  } as unknown as Response;
}

describe('issue-shared 共享 Issue 弹窗逻辑', () => {
  let globals: IssueSharedGlobals;
  const openMock = vi.fn();

  beforeEach(() => {
    setupDom();
    globals = {
      api: {
        get: vi.fn().mockResolvedValue({
          base_url: 'http://git.example',
          project: 'group/proj',
          assignee: 'zhangsan',
          labels: ['dfx', 'bug'],
        }),
        updateFailure: vi.fn().mockResolvedValue({ code: 0 }),
      },
      showToast: vi.fn(),
      resolveCredentialFromServer: vi.fn().mockResolvedValue('tok-1'),
      saveCredentialToServer: vi.fn().mockResolvedValue(undefined),
      closeIssueModal: vi.fn(),
      closeTokenModal: vi.fn(),
      loadTestSuiteData: vi.fn(),
      filterLogDetailLogs: vi.fn(),
      fetchMock: vi.fn(),
    };
    vi.stubGlobal('api', globals.api);
    vi.stubGlobal('API_BASE', '');
    vi.stubGlobal('showToast', globals.showToast);
    vi.stubGlobal('resolveCredentialFromServer', globals.resolveCredentialFromServer);
    vi.stubGlobal('saveCredentialToServer', globals.saveCredentialToServer);
    vi.stubGlobal('closeIssueModal', globals.closeIssueModal);
    vi.stubGlobal('closeTokenModal', globals.closeTokenModal);
    vi.stubGlobal('loadTestSuiteData', globals.loadTestSuiteData);
    vi.stubGlobal('filterLogDetailLogs', globals.filterLogDetailLogs);
    vi.stubGlobal('fetch', globals.fetchMock);
    vi.stubGlobal('PlatformProduct', { current: vi.fn(() => 'hci') });
    openMock.mockReset();
    vi.spyOn(window, 'open').mockImplementation(
      (...args: Parameters<Window['open']>) => {
        openMock(...args);
        return null;
      },
    );
    (0, eval)(issueScript);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('openIssueModal 回填隐藏字段与默认描述并加载 GitLab 配置', async () => {
    window.openIssueModal?.(12, '用例A', '断言失败');

    expect(document.getElementById('issue-source-type')).toHaveProperty('value', 'failure');
    expect(inputValue('issue-failure-id')).toBe('12');
    expect(inputValue('issue-title')).toBe('失败：用例A');
    expect(inputValue('issue-description')).toBe(
      '**失败原因：**\n断言失败\n\n**环境：**\n待补充\n\n**复现步骤：**\n1. \n\n**期望结果：**\n\n**实际结果：**',
    );
    expect(document.getElementById('issue-modal')?.classList.contains('on')).toBe(true);
    expect(globals.api.get).toHaveBeenCalledWith('/api/gitlab/config');

    await vi.waitFor(() => {
      expect(inputValue('issue-base-url')).toBe('http://git.example');
      expect(inputValue('issue-project')).toBe('group/proj');
      expect(inputValue('issue-assignee')).toBe('zhangsan');
      expect(inputValue('issue-labels')).toBe('dfx,bug');
    });
  });

  it('GitLab 配置加载失败时回退默认地址', async () => {
    globals.api.get.mockRejectedValueOnce(new Error('network'));
    await window.loadGitLabConfig?.();
    expect(inputValue('issue-base-url')).toBe('http://code.sangfor.org');
  });

  it('缺少标题或项目时提示且不发起请求', async () => {
    setIssueConfig({ baseUrl: 'http://git.example', project: '', title: '', description: 'd' });
    await window.submitIssue?.();
    expect(globals.showToast).toHaveBeenCalledWith('请填写标题和项目', 'error');
    expect(globals.fetchMock).not.toHaveBeenCalled();
  });

  it('无 Token 时展示 Token 弹窗并恢复按钮', async () => {
    globals.resolveCredentialFromServer.mockResolvedValueOnce(null);
    setIssueConfig({
      baseUrl: 'http://git.example',
      project: 'group/proj',
      title: '标题',
      description: '描述',
      notify: false,
    });
    const btn = document.getElementById('issue-submit-btn') as HTMLButtonElement;
    btn.disabled = false;
    btn.textContent = '创建';

    await window.submitIssue?.();

    expect(document.getElementById('token-modal')?.classList.contains('show')).toBe(true);
    expect(document.getElementById('token-domain')?.textContent).toBe('git.example');
    expect(inputValue('token-url')).toBe('http://git.example');
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('创建');
    expect(globals.fetchMock).not.toHaveBeenCalled();
  });

  it('平台产品作用域下走 /api/issues/create 并回写失败记录', async () => {
    globals.fetchMock.mockResolvedValueOnce(
      createResponse(true, { issue: { web_url: 'http://git.example/issues/1' } }),
    );
    setIssueConfig({
      baseUrl: 'http://git.example',
      project: 'group/proj',
      assignee: 'zhangsan',
      labels: 'dfx,bug',
      title: '失败：用例A',
      description: '描述正文',
      notify: true,
      failureId: '12',
      sourceType: 'failure',
    });

    await window.submitIssue?.();

    expect(globals.fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = globals.fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/issues/create');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      title: '失败：用例A',
      description: '描述正文',
      baseUrl: 'http://git.example',
      project: 'group/proj',
      token: 'tok-1',
      labels: 'dfx,bug',
      assignee: 'zhangsan',
    });
    expect(globals.api.updateFailure).toHaveBeenCalledWith('12', {
      issue_url: 'http://git.example/issues/1',
    });
    expect(globals.showToast).toHaveBeenCalledWith('Issue创建成功', 'success');
    expect(globals.closeIssueModal).toHaveBeenCalled();
    expect(globals.loadTestSuiteData).toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith('http://git.example/issues/1', '_blank');
  });

  it('非平台产品时直连 GitLab 接口，日志来源回写 inspection_log', async () => {
    vi.stubGlobal('PlatformProduct', { current: vi.fn(() => null) });
    globals.fetchMock
      .mockResolvedValueOnce(createResponse(true, { web_url: 'http://git.example/issues/2' }))
      .mockResolvedValueOnce(createResponse(true, { ok: true }));
    setIssueConfig({
      baseUrl: 'http://git.example',
      project: 'https://mq.code.sangfor.org/00000/dfx-issues',
      assignee: 'lisi',
      labels: 'dfx',
      title: '日志标题',
      description: '日志描述',
      notify: true,
      failureId: '55',
      sourceType: 'log',
    });

    await window.submitIssue?.();

    expect(globals.fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = globals.fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`http://git.example/api/v4/projects/${encodeURIComponent('00000/dfx-issues')}/issues`);
    expect((init.headers as Record<string, string>)['PRIVATE-TOKEN']).toBe('tok-1');
    expect(JSON.parse(String(init.body))).toEqual({
      title: '日志标题',
      description: '日志描述',
      labels: 'dfx',
      assignee_username: 'lisi',
    });
    const [putUrl, putInit] = globals.fetchMock.mock.calls[1] as [string, RequestInit];
    expect(putUrl).toBe('/api/ops/logs/55');
    expect(putInit.method).toBe('PUT');
    expect(JSON.parse(String(putInit.body))).toEqual({
      issue_url: 'http://git.example/issues/2',
    });
    expect(globals.filterLogDetailLogs).toHaveBeenCalled();
    expect(globals.api.updateFailure).not.toHaveBeenCalled();
    expect(openMock).toHaveBeenCalledWith('http://git.example/issues/2', '_blank');
  });

  it('401/403 提示 Token 失效并打开 Token 弹窗', async () => {
    globals.fetchMock.mockResolvedValueOnce(createResponse(false, { message: 'unauthorized' }, 401));
    setIssueConfig({
      baseUrl: 'http://git.example',
      project: 'group/proj',
      title: '标题',
      description: '描述',
    });

    await window.submitIssue?.();

    expect(globals.showToast).toHaveBeenCalledWith('Token 已过期或无权限，请重新配置', 'error');
    expect(document.getElementById('token-modal')?.classList.contains('show')).toBe(true);
    const btn = document.getElementById('issue-submit-btn') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('创建');
  });

  it('非 JSON 错误响应提示 HTTP 状态码', async () => {
    globals.fetchMock.mockResolvedValueOnce(createResponse(false, 'oops', 500, 'text/plain'));
    setIssueConfig({ baseUrl: 'http://git.example', project: 'group/proj', title: '标题', description: '描述' });

    await window.submitIssue?.();

    expect(globals.showToast).toHaveBeenCalledWith('创建Issue失败: HTTP 500', 'error');
  });

  it('JSON 错误响应优先提示 message 字段', async () => {
    globals.fetchMock.mockResolvedValueOnce(createResponse(false, { message: '项目不存在' }, 404));
    setIssueConfig({ baseUrl: 'http://git.example', project: 'group/proj', title: '标题', description: '描述' });

    await window.submitIssue?.();

    expect(globals.showToast).toHaveBeenCalledWith('创建Issue失败: 项目不存在', 'error');
  });

  it('创建成功但缺少 web_url 时提示失败', async () => {
    globals.fetchMock.mockResolvedValueOnce(createResponse(true, { issue: {} }));
    setIssueConfig({ baseUrl: 'http://git.example', project: 'group/proj', title: '标题', description: '描述' });

    await window.submitIssue?.();

    expect(globals.showToast).toHaveBeenCalledWith('创建失败: 未知错误', 'error');
    expect(openMock).not.toHaveBeenCalled();
    expect(globals.closeIssueModal).not.toHaveBeenCalled();
  });

  it('提交异常时提示错误并恢复按钮', async () => {
    globals.resolveCredentialFromServer.mockRejectedValueOnce(new Error('服务异常'));
    setIssueConfig({ baseUrl: 'http://git.example', project: 'group/proj', title: '标题', description: '描述' });

    await window.submitIssue?.();

    expect(globals.showToast).toHaveBeenCalledWith('创建失败: 服务异常', 'error');
    const btn = document.getElementById('issue-submit-btn') as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('创建');
  });

  it('saveToken 校验空令牌并保存成功关闭弹窗', async () => {
    (document.getElementById('token-url') as HTMLInputElement).value = 'http://git.example';
    (document.getElementById('token-input') as HTMLInputElement).value = '';

    await (window as unknown as Record<string, () => Promise<void> | void>).saveToken?.();

    expect(globals.showToast).toHaveBeenCalledWith('请输入令牌', 'error');
    expect(globals.saveCredentialToServer).not.toHaveBeenCalled();

    globals.showToast.mockClear();
    (document.getElementById('token-input') as HTMLInputElement).value = 'new-token';
    await (window as unknown as Record<string, () => Promise<void> | void>).saveToken?.();

    expect(globals.saveCredentialToServer).toHaveBeenCalledWith('http://git.example', 'new-token');
    expect(globals.showToast).toHaveBeenCalledWith('令牌已保存到服务端', 'success');
    expect(globals.closeTokenModal).toHaveBeenCalled();
  });

  it('saveToken 保存失败时提示错误且不关闭弹窗', async () => {
    globals.saveCredentialToServer.mockRejectedValueOnce(new Error('保存异常'));
    (document.getElementById('token-url') as HTMLInputElement).value = 'http://git.example';
    (document.getElementById('token-input') as HTMLInputElement).value = 'new-token';

    await (window as unknown as Record<string, () => Promise<void> | void>).saveToken?.();

    expect(globals.showToast).toHaveBeenCalledWith('保存失败: 保存异常', 'error');
    expect(globals.closeTokenModal).not.toHaveBeenCalled();
  });
});
