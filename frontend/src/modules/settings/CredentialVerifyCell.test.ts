import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import CredentialVerifyCell from './CredentialVerifyCell.vue';

describe('CredentialVerifyCell 验证结论单元格', () => {
  it('无缓存时展示未验证', () => {
    const w = mount(CredentialVerifyCell, { props: { entry: null } });
    expect(w.text()).toBe('未验证');
    w.unmount();
  });

  it('验证中展示进行态', () => {
    const w = mount(CredentialVerifyCell, { props: { entry: { pending: true } } });
    expect(w.text()).toBe('验证中…');
    w.unmount();
  });

  it('缓存仅写入 display.error 时也展示错误原因', () => {
    const w = mount(CredentialVerifyCell, {
      props: {
        entry: {
          display: {
            kind: 'error',
            error: '认证失败：token 无效',
            message: '认证失败：token 无效',
            who: null,
          },
        },
      },
    });
    expect(w.text()).toBe('✗ 认证失败：token 无效');
    w.unmount();
  });

  it('顶层 error 优先于 display.error', () => {
    const w = mount(CredentialVerifyCell, {
      props: {
        entry: {
          error: '网络错误',
          display: { kind: 'error', error: '401', message: '401', who: null },
        },
      },
    });
    expect(w.text()).toBe('✗ 网络错误');
    w.unmount();
  });

  it('错误但无任何原因时兜底文案', () => {
    const w = mount(CredentialVerifyCell, {
      props: { entry: { error: '', display: { kind: 'error', who: null } } },
    });
    expect(w.text()).toBe('✗ 验证失败');
    w.unmount();
  });

  it('成功与备注态展示标签、身份与备注', () => {
    const ok = mount(CredentialVerifyCell, {
      props: {
        entry: {
          display: {
            kind: 'ok',
            label: '凭据可用',
            who: { name: '张三', username: 'zhangsan' },
          },
        },
      },
    });
    expect(ok.text()).toContain('✓ 凭据可用');
    expect(ok.text()).toContain('张三（zhangsan）');
    ok.unmount();

    const note = mount(CredentialVerifyCell, {
      props: {
        entry: {
          display: {
            kind: 'note',
            label: '凭据有效',
            note: '写权限要填仓库地址才能实测',
            who: { username: 'root' },
          },
        },
      },
    });
    expect(note.text()).toContain('✓ 凭据有效');
    expect(note.text()).toContain('root');
    expect(note.text()).toContain('写权限要填仓库地址才能实测');
    note.unmount();
  });
});
