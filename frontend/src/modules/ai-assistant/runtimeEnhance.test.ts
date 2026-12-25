/**
 * runtimeEnhance：vendor 脚本按 __OPS_BASE__ 前缀加载。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type OpsWindow = Window & { __OPS_BASE__?: string; hljs?: unknown; mermaid?: unknown };

function scriptSrcs(): string[] {
  return Array.from(document.head.querySelectorAll('script'))
    .map((s) => s.getAttribute('src') || '');
}

function clearScripts(): void {
  document.head.querySelectorAll('script').forEach((el) => el.remove());
}

beforeEach(() => {
  vi.resetModules();
  clearScripts();
  delete (window as OpsWindow).hljs;
  delete (window as OpsWindow).mermaid;
  delete (window as OpsWindow).__OPS_BASE__;
});

afterEach(() => {
  clearScripts();
  delete (window as OpsWindow).__OPS_BASE__;
});

describe('runtimeEnhance vendor 地址', () => {
  it('未配置 __OPS_BASE__ 时使用根路径 /vendor', async () => {
    const mod = await import('./runtimeEnhance');
    void mod.loadHljs();
    void mod.loadMermaid();
    expect(scriptSrcs()).toEqual(['/vendor/highlight.min.js', '/vendor/mermaid.min.js']);
  });

  it('配置 __OPS_BASE__ 后高亮与 mermaid 脚本都走路径前缀', async () => {
    (window as OpsWindow).__OPS_BASE__ = '/test';
    const mod = await import('./runtimeEnhance');
    void mod.loadHljs();
    void mod.loadMermaid();
    expect(scriptSrcs()).toEqual(['/test/vendor/highlight.min.js', '/test/vendor/mermaid.min.js']);
  });

  it('__OPS_BASE__ 结尾带斜杠时不产生双斜杠', async () => {
    (window as OpsWindow).__OPS_BASE__ = '/test/';
    const mod = await import('./runtimeEnhance');
    void mod.loadHljs();
    expect(scriptSrcs()).toEqual(['/test/vendor/highlight.min.js']);
  });

  it('脚本加载失败后清除缓存的失败 Promise，再次调用会重新加载', async () => {
    const mod = await import('./runtimeEnhance');
    const first = mod.loadHljs();
    const firstScript = document.head.querySelector('script') as HTMLScriptElement;
    expect(firstScript.getAttribute('src')).toBe('/vendor/highlight.min.js');
    firstScript.onerror?.(new Event('error'));
    await expect(first).rejects.toThrow('highlight 加载失败');
    expect(document.head.querySelector('script')).toBeNull();

    const retry = mod.loadHljs();
    const retryScript = document.head.querySelector('script') as HTMLScriptElement;
    expect(retryScript).not.toBeNull();
    expect(retryScript.getAttribute('src')).toBe('/vendor/highlight.min.js');
    (window as OpsWindow).hljs = {};
    retryScript.onload?.(new Event('load'));
    await expect(retry).resolves.toBeUndefined();

    const mermaidFirst = mod.loadMermaid();
    const mermaidScript = document.head.querySelector('script[src="/vendor/mermaid.min.js"]') as HTMLScriptElement;
    expect(mermaidScript).not.toBeNull();
    mermaidScript.onload?.(new Event('load'));
    await expect(mermaidFirst).rejects.toThrow('mermaid 加载失败');
    expect(document.head.querySelector('script[src="/vendor/mermaid.min.js"]')).toBeNull();
    const mermaidRetry = mod.loadMermaid();
    expect(document.head.querySelector('script[src="/vendor/mermaid.min.js"]')).not.toBeNull();
    (window as OpsWindow).mermaid = { initialize: vi.fn(), render: vi.fn() };
    (document.head.querySelector('script[src="/vendor/mermaid.min.js"]') as HTMLScriptElement).onload?.(new Event('load'));
    await expect(mermaidRetry).resolves.toBeUndefined();
  });
});
