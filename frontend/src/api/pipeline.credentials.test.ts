import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveCredentialFromServer, saveCredentialToServer } from './pipeline';

function mockFetch(ok: boolean, status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok, status, json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GitLab 凭据解析/保存', () => {
  it('保存时保留协议/端口/路径，不再截成 hostname，成功后正常 resolve', async () => {
    const fetchMock = mockFetch(true, 200, { success: true, host: 'https://gitlab.example.com:8443/group/repo' });
    await saveCredentialToServer('  https://gitlab.example.com:8443/group/repo  ', 'glpat-x');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/credentials');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      provider: 'gitlab',
      host: 'https://gitlab.example.com:8443/group/repo',
      secret: 'glpat-x',
      label: 'default',
      scope: 'read',
      is_default: true,
    });
  });

  it('解析时同样按完整地址传 host（含协议/端口/路径）并取回 secret', async () => {
    const fetchMock = mockFetch(true, 200, { success: true, secret: 'glpat-stored' });
    await expect(resolveCredentialFromServer('http://git.example:8080/group/repo')).resolves.toBe('glpat-stored');
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new URL(url, 'http://localhost').pathname).toBe('/api/credentials/resolve');
    expect(new URL(url, 'http://localhost').searchParams.get('host')).toBe('http://git.example:8080/group/repo');
  });

  it('后端 400 NO_SCHEME 时抛出响应里的中文提示而不是错误码', async () => {
    mockFetch(false, 400, {
      success: false,
      error: 'NO_SCHEME',
      message: '地址必须带协议前缀（如 https://）',
    });
    await expect(saveCredentialToServer('gitlab.example.com', 't')).rejects.toThrow('地址必须带协议前缀（如 https://）');
  });

  it('HTTP 500 且响应体没有 error 字段时也要失败，不能静默成功', async () => {
    mockFetch(false, 500, {});
    await expect(saveCredentialToServer('https://git.example', 't')).rejects.toThrow('保存失败（HTTP 500）');
  });

  it('HTTP 200 但 success 不为 true 时抛出 error 文案', async () => {
    mockFetch(true, 200, { success: false, error: 'FORBIDDEN' });
    await expect(saveCredentialToServer('https://git.example', 't')).rejects.toThrow('FORBIDDEN');
  });

  it('HTTP 200 返回空对象（非 JSON 回退）时也不能当作保存成功', async () => {
    mockFetch(true, 200, {});
    await expect(saveCredentialToServer('https://git.example', 't')).rejects.toThrow('保存失败（HTTP 200）');
  });

  it('解析接口未找到凭据时返回 null', async () => {
    mockFetch(false, 404, { success: false, error: 'NO_CREDENTIAL' });
    await expect(resolveCredentialFromServer('https://git.example')).resolves.toBeNull();
  });
});
