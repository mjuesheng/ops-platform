import { beforeEach, describe, expect, it } from 'vitest';
import { OPS_TABS, currentProductCode, isAcgProduct } from './opsPageModel';

describe('opsPageModel 环境运维页模型', () => {
  beforeEach(() => {
    Reflect.deleteProperty(window, 'PlatformProduct');
  });

  it('页签按 运维总览 / AI运维 / 运维配置 排列', () => {
    expect(OPS_TABS.map((t) => t.key)).toEqual(['overview', 'ai', 'config']);
    expect(OPS_TABS.map((t) => t.label)).toEqual(['运维总览', 'AI运维', '运维配置']);
  });

  it('仅 acg 产品（忽略大小写与空白）判定为 ACG', () => {
    expect(isAcgProduct('acg')).toBe(true);
    expect(isAcgProduct(' ACG ')).toBe(true);
    expect(isAcgProduct('hci')).toBe(false);
    expect(isAcgProduct('')).toBe(false);
    expect(isAcgProduct(null)).toBe(false);
    expect(isAcgProduct(undefined)).toBe(false);
  });

  it('当前产品缺省回落 hci，存在时返回平台产品编码', () => {
    expect(currentProductCode()).toBe('hci');
    window.PlatformProduct = { current: () => 'acg' } as unknown as Window['PlatformProduct'];
    expect(currentProductCode()).toBe('acg');
    window.PlatformProduct = { current: () => '' } as unknown as Window['PlatformProduct'];
    expect(currentProductCode()).toBe('hci');
  });
});
