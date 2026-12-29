/**
 * AI 运维详情页（testclaw-detail）共享类型与安全取值工具。
 *
 * 数据来源：/api/testclaw/results/:id 等服务端返回的结构化 JSON，字段随异常来源变化，
 * 历史页面大量按字段动态读取；这里保留宽松的 Record 类型，避免为动态数据伪造字段。
 */

export type TcRec = Record<string, unknown>;

/** 转成普通对象；非对象返回空对象。 */
export function asRec(value: unknown): TcRec {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as TcRec)
    : {};
}

/** 转成对象数组（跳过非对象项）。 */
export function asRecArray(value: unknown): TcRec[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is TcRec => item !== null && typeof item === 'object');
}

/** 安全转字符串（null/undefined -> 空串）。 */
export function asStr(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

/** 宽松真值判断：兼容 true / 1 / '1'。 */
export function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

/** HTML 转义（与旧页 escHtml 一致）。 */
export function escHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
