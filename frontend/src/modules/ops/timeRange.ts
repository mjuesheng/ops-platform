/**
 * AI 巡检时间范围的纯逻辑。
 *
 * 从 OpsTimeRange.vue 抽出来是为了可测：这些函数没有副作用、
 * 不依赖 DOM，单独测比挂载整个 naive-ui 选择器可靠得多。
 */

export interface Preset {
    label: string;
    minutes: number;
    key: string;
}

/** 预设：与监控中心保持一致，另加「最近 30 天」 */
export const PRESETS: Preset[] = [
    { label: '15 分钟', minutes: 15, key: 'last15m' },
    { label: '1 小时', minutes: 60, key: 'last1h' },
    { label: '6 小时', minutes: 360, key: 'last6h' },
    { label: '24 小时', minutes: 1440, key: 'last24h' },
    { label: '7 天', minutes: 10080, key: 'last7d' },
    { label: '15 天', minutes: 21600, key: 'last15d' },
    { label: '30 天', minutes: 43200, key: 'last30d' },
];

/** 默认跨度：24 小时 */
export const DEFAULT_MINUTES = 1440;

/** 以「现在」为终点，往回推 minutes 分钟 → [起, 止] 毫秒时间戳 */
export function rangeOf(minutes: number, now: number = Date.now()): [number, number] {
    return [now - minutes * 60_000, now];
}

/** 'YYYY-MM-DDTHH:mm' → 毫秒时间戳；非法返回 null */
export function fromLocalInput(s: string): number | null {
    const t = Date.parse(String(s || '').replace('T', ' '));
    return Number.isFinite(t) ? t : null;
}

/** 毫秒时间戳 → 'YYYY-MM-DDTHH:mm'（datetime-local 兼容，本地时区） */
export function toLocalInput(ts: number): string {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, '0');
    return (
        d.getFullYear() +
        '-' + pad(d.getMonth() + 1) +
        '-' + pad(d.getDate()) +
        'T' + pad(d.getHours()) +
        ':' + pad(d.getMinutes())
    );
}

/** 反推区间命中了哪个预设；跨度不是标准档位就是 'custom' */
export function presetOf(range: [number, number] | null): string {
    if (!range) return 'custom';
    const span = Math.round((range[1] - range[0]) / 60_000);
    const hit = PRESETS.find((p) => Math.abs(p.minutes - span) <= 1);
    return hit ? hit.key : 'custom';
}

/**
 * 算初始区间：优先用宿主给的 start/end；没有或非法就按 preset 推。
 * legacy 侧传进来的是字符串，可能空、可能格式不对，这里统一兜住。
 */
export function initialRange(
    start: string,
    end: string,
    preset: string,
    now: number = Date.now(),
): [number, number] {
    const s = fromLocalInput(start);
    const e = fromLocalInput(end);
    if (s !== null && e !== null && e > s) return [s, e];
    const hit = PRESETS.find((p) => p.key === preset);
    return rangeOf(hit ? hit.minutes : DEFAULT_MINUTES, now);
}

/** naive-ui shortcuts 需要的形式：{ 标签: () => [起, 止] } */
export function buildShortcuts(now: () => number = Date.now): Record<string, () => [number, number]> {
    const out: Record<string, () => [number, number]> = {};
    for (const p of PRESETS) out[p.label] = () => rangeOf(p.minutes, now());
    return out;
}
