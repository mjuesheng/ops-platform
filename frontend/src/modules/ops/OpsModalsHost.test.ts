/**
 * OpsModalsHost 单测：验证常驻宿主向 window 暴露的弹窗/会话桥接，以及卸载时的条件清理。
 * 数据来源：真实子组件以 stub 替换，只验证宿主注册与清理逻辑。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';

vi.mock('./OpsImportDialogs.vue', () => ({
  default: {
    name: 'OpsImportDialogsStub',
    setup(_props: unknown, { expose }: { expose: (api: Record<string, () => void>) => void }) {
      expose({
        open: () => undefined,
        openConfig: () => undefined,
        openLogsList: () => undefined,
        openLeakIssue: () => undefined,
      });
      return () => null;
    },
  },
}));
vi.mock('./OpsIssueModals.vue', () => ({
  default: {
    name: 'OpsIssueModalsStub',
    setup(_props: unknown, { expose }: { expose: (api: Record<string, () => void>) => void }) {
      expose({
        open: () => undefined,
        openConfig: () => undefined,
        openLogsList: () => undefined,
        openLeakIssue: () => undefined,
      });
      return () => null;
    },
  },
}));
vi.mock('./OpsCollectDialogs.vue', () => ({
  default: {
    name: 'OpsCollectDialogsStub',
    setup(_props: unknown, { expose }: { expose: (api: Record<string, () => void>) => void }) {
      expose({
        open: () => undefined,
        openConfig: () => undefined,
        openLogsList: () => undefined,
        openLeakIssue: () => undefined,
      });
      return () => null;
    },
  },
}));

import OpsModalsHost from './OpsModalsHost.vue';
import { thSessionUrl } from './opsAiModel';

afterEach(() => {
  Reflect.deleteProperty(window, 'openImportModal');
  Reflect.deleteProperty(window, 'openCollectModal');
  Reflect.deleteProperty(window, 'openCollectLogsListModal');
  Reflect.deleteProperty(window, '_openLeakIssueModal');
  Reflect.deleteProperty(window, 'thSessionUrl');
});

describe('OpsModalsHost 全局桥接', () => {
  it('挂载时注册弹窗与会话 URL 桥接，卸载时清理应清理的引用', () => {
    const wrapper = mount(OpsModalsHost);
    expect(typeof window.openImportModal).toBe('function');
    expect(typeof window.openCollectModal).toBe('function');
    expect(typeof window.openCollectLogsListModal).toBe('function');
    expect(typeof window._openLeakIssueModal).toBe('function');
    expect(typeof window.thSessionUrl).toBe('function');
    expect(window.thSessionUrl?.('thread-1')).toBe(thSessionUrl('thread-1'));
    expect(thSessionUrl('thread 1')).toContain('#ai-assistant?tab=runtime&thread=thread+1');

    wrapper.unmount();
    expect(window.openImportModal).toBeUndefined();
    expect(window.openCollectModal).toBeUndefined();
    expect(window.openCollectLogsListModal).toBeUndefined();
    expect(window._openLeakIssueModal).toBeUndefined();
    expect(window.thSessionUrl).toBeUndefined();
  });

  it('卸载时不会删除后来替换的其他宿主引用', () => {
    const wrapper = mount(OpsModalsHost);
    const replacement = vi.fn();
    window.thSessionUrl = replacement;
    window.openImportModal = replacement;
    wrapper.unmount();
    expect(window.thSessionUrl).toBe(replacement);
    expect(window.openImportModal).toBe(replacement);
  });
});
