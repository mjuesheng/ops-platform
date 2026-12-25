/**
 * 凭据库标签（useCredentials）行为测试。
 * 覆盖原 credential_display / credential_http_verify 前端部分：验证后权限列即时更新、
 * 自动验证只验自己的可验凭据、手动重验复用同一路径、新增/删除/查看/换新凭据。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  listCredentials: vi.fn(),
  verifyCredential: vi.fn(),
  getCredentialSecret: vi.fn(),
  saveCredential: vi.fn(),
  deleteCredential: vi.fn(),
}));

vi.mock('../../api/settings', () => api);

import { useCredentials } from './useCredentials';

const GITEA = 'https://gitea.example.test';
const TROUBLE = 'https://trouble.example.test';

const alertMock = vi.fn();
let confirmResult = true;
const confirmMock = vi.fn(() => confirmResult);
const toastMock = vi.fn();

let state: ReturnType<typeof useCredentials>;

beforeEach(() => {
  vi.clearAllMocks();
  confirmResult = true;
  window.alert = alertMock;
  window.confirm = confirmMock;
  window.showToast = toastMock;
  state = useCredentials();
});

afterEach(() => {
  delete window.showToast;
});

describe('凭据库加载与自动验证', () => {
  it('加载列表：自己的可验且上次失败的凭据自动重验，别人的不验', async () => {
    api.listCredentials.mockResolvedValue({
      credentials: [
        { provider: 'gitlab', host: GITEA, label: 'default', mine: true, verifiable: true, check_error: '上次失败' },
        { provider: 'gitlab', host: GITEA, label: 'other', mine: false, verifiable: true },
      ],
    });
    api.verifyCredential.mockResolvedValue({ success: true, ok: true });
    await state.load();
    await vi.waitFor(() => expect(api.verifyCredential).toHaveBeenCalledTimes(1));
    expect(api.verifyCredential).toHaveBeenCalledWith({ provider: 'gitlab', host: GITEA, label: 'default' });
    expect(state.rows.value).toHaveLength(2);
  });

  it('加载列表：已有成功记录的凭据走本地缓存，不重复验证', async () => {
    api.listCredentials.mockResolvedValue({
      credentials: [
        { provider: 'gitlab', host: GITEA, label: 'default', mine: true, verifiable: true, checked_at: '2026-12-01' },
      ],
    });
    await state.load();
    await flushPromises();
    expect(api.verifyCredential).not.toHaveBeenCalled();
    expect(state.verifyOf(state.rows.value[0])?.display?.kind).toBe('ok');
  });

  it('加载失败时把错误写进 loadError 并清空 loading', async () => {
    api.listCredentials.mockRejectedValue(new Error('数据库不可用'));
    await state.load();
    expect(state.loadError.value).toBe('数据库不可用');
    expect(state.loading.value).toBe(false);
  });
});

describe('验证完成后权限列立即更新（runVerifyForRow）', () => {
  it('Gitea 判出只读 → 权限列当场变"只读"，不用刷新整页', async () => {
    api.listCredentials.mockResolvedValue({ credentials: [{ provider: 'gitlab', host: GITEA, label: 'default', mine: false, verifiable: true }] });
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true, verifiable: true }];
    api.verifyCredential.mockResolvedValue({ success: true, ok: true, can_write: false, write_check: 'repo_permissions' });
    await state.reverify(0);
    const row = state.rows.value[0];
    expect(row.scope).toBe('read');
    expect(row.write_check).toBe('repo_permissions');
    expect(row.check_error).toBeNull();
    expect(state.verifyOf(row)?.display?.kind).toBe('ok');
  });

  it('Gitea 判出可写 → write', async () => {
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', scope: 'read', mine: true, verifiable: true }];
    api.verifyCredential.mockResolvedValue({ success: true, ok: true, can_write: true, write_check: 'repo_permissions' });
    await state.reverify(0);
    expect(state.rows.value[0].scope).toBe('write');
  });

  it('排障平台"不涉及" → 不改动已有的 scope', async () => {
    state.rows.value = [{ provider: 'collect', host: TROUBLE, label: 'default', scope: null, mine: true, verifiable: true }];
    api.verifyCredential.mockResolvedValue({ success: true, ok: true, can_write: null, write_check: 'not_applicable' });
    await state.reverify(0);
    expect(state.rows.value[0].scope).toBeNull();
    expect(state.rows.value[0].write_check).toBe('not_applicable');
  });

  it('判不了（null 且不是不涉及）→ 保留原 scope，不降级成只读', async () => {
    state.rows.value = [{ provider: 'gitlab', host: 'https://git.sangfor.com', scope: 'write', mine: true, verifiable: true }];
    api.verifyCredential.mockResolvedValue({ success: true, ok: true, can_write: null, write_check: 'git_probe' });
    await state.reverify(0);
    expect(state.rows.value[0].scope).toBe('write');
  });

  it('验证失败时把原因写进 check_error 和缓存', async () => {
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true, verifiable: true }];
    api.verifyCredential.mockResolvedValue({ success: true, ok: false, message: '认证失败' });
    await state.reverify(0);
    expect(state.rows.value[0].check_error).toBe('认证失败');
    expect(state.verifyOf(state.rows.value[0])?.display?.kind).toBe('error');
  });
});

describe('新增凭据校验与保存', () => {
  it('gitlab 未填地址 → 提示请输入地址', async () => {
    await state.add();
    expect(toastMock).toHaveBeenCalledWith('请输入地址', 'error');
    expect(api.saveCredential).not.toHaveBeenCalled();
  });

  it('地址不带协议前缀 → 提示要带协议前缀', async () => {
    state.addForm.value = { provider: 'gitlab', host: 'git.example.test', label: '', token: 'x', isDefault: false };
    await state.add();
    expect(toastMock).toHaveBeenCalledWith('地址要带协议前缀，例如 https://git.example.test', 'error');
    expect(api.saveCredential).not.toHaveBeenCalled();
  });

  it('缺少凭据内容 → 提示请输入凭据内容', async () => {
    state.addForm.value = { provider: 'gitlab', host: GITEA, label: '', token: '  ', isDefault: false };
    await state.add();
    expect(toastMock).toHaveBeenCalledWith('请输入凭据内容', 'error');
    expect(api.saveCredential).not.toHaveBeenCalled();
  });

  it('保存成功：默认 label=default、scope=read、清空表单并提示', async () => {
    state.addForm.value = { provider: 'gitlab', host: GITEA, label: '', token: 'tok', isDefault: true };
    api.saveCredential.mockResolvedValue({ success: true });
    api.listCredentials.mockResolvedValue({ credentials: [] });
    await state.add();
    expect(api.saveCredential).toHaveBeenCalledWith({
      provider: 'gitlab',
      host: GITEA,
      secret: 'tok',
      label: 'default',
      scope: 'read',
      secret_type: 'token',
      is_default: true,
      shared: false,
    });
    expect(toastMock).toHaveBeenCalledWith(`已保存：gitlab / ${GITEA} / default`, 'success');
    expect(state.addForm.value.host).toBe('');
  });
});

describe('删除凭据', () => {
  it('取消确认时什么都不做', async () => {
    confirmResult = false;
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true }];
    await state.remove(0);
    expect(api.deleteCredential).not.toHaveBeenCalled();
  });

  it('删除共享凭据会带 shared=1 并标记（共享）', async () => {
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: false }];
    api.deleteCredential.mockResolvedValue({ success: true });
    api.listCredentials.mockResolvedValue({ credentials: [] });
    await state.remove(0);
    expect(confirmMock).toHaveBeenCalledWith(`确定删除凭据 gitlab / ${GITEA} / default（共享）？`);
    expect(api.deleteCredential).toHaveBeenCalledWith({ provider: 'gitlab', host: GITEA, label: 'default', shared: '1' });
  });
});

describe('查看与换新凭据弹窗', () => {
  it('查看弹窗读取明文密钥', async () => {
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true }];
    api.getCredentialSecret.mockResolvedValue({ success: true, secret: 'glpat-1234' });
    await state.openDialog(0, 'view');
    expect(api.getCredentialSecret).toHaveBeenCalledWith({ provider: 'gitlab', host: GITEA, label: 'default' });
    expect(state.dialog.value.open).toBe(true);
    expect(state.dialog.value.mode).toBe('view');
    expect(state.dialog.value.secret).toBe('glpat-1234');
  });

  it('换新凭据的"验证这份"只验不存', async () => {
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true }];
    await state.openDialog(0, 'replace');
    expect(api.getCredentialSecret).not.toHaveBeenCalled();
    state.dialog.value.input = 'new-token';
    api.verifyCredential.mockResolvedValue({ success: true, ok: true, identity: { username: 'u1' } });
    await state.verifyReplacement();
    expect(api.verifyCredential).toHaveBeenCalledWith({ provider: 'gitlab', host: GITEA, secret: 'new-token' });
    expect(api.saveCredential).not.toHaveBeenCalled();
    expect(state.dialog.value.resultText).toBe('✓ 凭据可用');
    expect(state.dialog.value.resultColor).toBe('green');
  });

  it('换新凭据保存后重新加载并重验', async () => {
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true, scope: 'read' }];
    await state.openDialog(0, 'replace');
    state.dialog.value.input = 'new-token';
    api.saveCredential.mockResolvedValue({ success: true });
    api.listCredentials.mockResolvedValue({
      credentials: [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true, verifiable: true }],
    });
    api.verifyCredential.mockResolvedValue({ success: true, ok: true });
    await state.saveReplacement();
    expect(api.saveCredential).toHaveBeenCalledWith({
      provider: 'gitlab',
      host: GITEA,
      secret: 'new-token',
      label: 'default',
      scope: 'read',
      secret_type: 'token',
      is_default: false,
      shared: false,
    });
    expect(toastMock).toHaveBeenCalledWith('已更新，正在重新验证…', 'success');
    await vi.waitFor(() => expect(api.verifyCredential).toHaveBeenCalled());
  });
});


describe('凭据查看请求竞态', () => {
  it('查看请求返回前关闭弹窗：不写回明文且 loading 归零', async () => {
    let resolveSecret: (value: { success: boolean; secret?: string }) => void = () => {};
    api.getCredentialSecret.mockImplementation(
      () => new Promise<{ success: boolean; secret?: string }>((resolve) => { resolveSecret = resolve; }),
    );
    state.rows.value = [{ provider: 'gitlab', host: GITEA, label: 'default', mine: true }];
    const pending = state.openDialog(0, 'view');
    state.closeDialog();
    resolveSecret({ success: true, secret: 'old-secret' });
    await pending;
    await flushPromises();
    expect(state.dialog.value.open).toBe(false);
    expect(state.dialog.value.secret).toBe('');
    expect(state.dialog.value.loading).toBe(false);
  });

  it('先看 A 再看 B：A 的迟到响应不覆盖 B 的明文', async () => {
    const resolvers: Array<(value: { success: boolean; secret?: string }) => void> = [];
    api.getCredentialSecret.mockImplementation(
      () => new Promise<{ success: boolean; secret?: string }>((resolve) => { resolvers.push(resolve); }),
    );
    state.rows.value = [
      { provider: 'gitlab', host: GITEA, label: 'default', mine: true },
      { provider: 'gitlab', host: TROUBLE, label: 'other', mine: true },
    ];
    const pendingA = state.openDialog(0, 'view');
    const pendingB = state.openDialog(1, 'view');
    resolvers[1]({ success: true, secret: 'B-secret' });
    await pendingB;
    expect(state.dialog.value.secret).toBe('B-secret');
    resolvers[0]({ success: true, secret: 'A-secret' });
    await pendingA;
    await flushPromises();
    expect(state.dialog.value.secret).toBe('B-secret');
    expect(state.dialog.value.index).toBe(1);
    expect(state.dialog.value.loading).toBe(false);
  });
});
