/**
 * 版本解析公共函数
 * 解析 product_version 原始字符串，提取主版本号（如 6.12.0）和产品类型
 */

/**
 * 解析原始版本字符串，返回 { product, version }
 * @param {string} rawVersion - 原始版本字符串，如 "6.12.0_B\nbuild 2026-05-06 14:54:21"
 * @returns {{ product: string, version: string }}
 */
function parseVersion(rawVersion) {
    if (!rawVersion) return { product: 'HCI', version: 'unknown' };

    // 提取主版本号：取第一行第一个空格前的部分
    let version = rawVersion.split('\n')[0].split(' ')[0].trim();
    let product = 'HCI';
    let ver = version;

    const match = version.match(/^(HCI|SCP)[-_]?(.*)$/i);
    if (match) {
        product = match[1].toUpperCase();
        ver = match[2] || version;
    } else if (version.match(/^[\d.]+/)) {
        product = 'HCI';
        ver = version.match(/^[\d.]+/)[0];
    }

    // 如果版本号还包含非数字后缀（如 _B），提取纯数字部分
    if (ver && ver.match(/[_\/-]/)) {
        const numMatch = ver.match(/^[\d.]+/);
        if (numMatch) {
            ver = numMatch[0];
        }
    }

    if (!ver || ver.length < 2) {
        ver = version.substring(0, 10);
    }

    return { product, version: ver };
}

module.exports = { parseVersion };