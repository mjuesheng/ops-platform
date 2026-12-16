/** 升级包与实机架构判定：只区分 x86 / arm 两族，识别不了返回 null。 */
import { basename } from 'node:path';
/** 仅辨识明确的 x86 / arm 两族；其余架构返回 null，由调用方判为无法校验。 */
export function archFamilyOf(raw) {
    const value = raw.toLowerCase();
    if (!value)
        return null;
    if (/(aarch64|arm64|armv\d|^arm\b)/.test(value))
        return 'arm';
    if (/(x86_64|amd64|i[3-6]86|\bx86\b|em64t)/.test(value))
        return 'x86';
    return null;
}
/** 从升级包文件名（或 URL）提取架构族。 */
export function packageArch(file) {
    let base = file;
    if (/^https?:\/\//i.test(base)) {
        try {
            base = decodeURIComponent(new URL(base).pathname.split('/').pop() ?? '');
        }
        catch {
            base = '';
        }
    }
    return archFamilyOf(basename(base));
}
