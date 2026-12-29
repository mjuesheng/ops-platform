/**
 * 环境运维页纯模型：页签定义与平台产品判定。
 * 数据来源：PlatformProduct.current()（加载时产品，切换产品会整页重载）。
 * 口径：ACG 产品隐藏「采集记录」入口，其余产品展示。
 */
export type OpsTabKey = 'overview' | 'ai' | 'config';

export interface OpsTabDef {
  key: OpsTabKey;
  label: string;
}

export const OPS_TABS: readonly OpsTabDef[] = [
  { key: 'overview', label: '运维总览' },
  { key: 'ai', label: 'AI运维' },
  { key: 'config', label: '运维配置' },
];

export function isAcgProduct(code: string | null | undefined): boolean {
  return String(code ?? '')
    .trim()
    .toLowerCase() === 'acg';
}

export function currentProductCode(): string {
  const raw = window.PlatformProduct?.current?.();
  return typeof raw === 'string' && raw ? raw : 'hci';
}
