/**
 * Cookie 解析工具函数
 */

/**
 * 解析 Cookie 字符串为对象
 * @param {string} cookieHeader
 * @returns {Object}
 */
function parseCookies(cookieHeader) {
  if (!cookieHeader) return {};
  return Object.fromEntries(
    cookieHeader.split(';').map(c => {
      const [key, ...val] = c.trim().split('=');
      return [key, decodeURIComponent(val.join('='))];
    })
  );
}

module.exports = { parseCookies };
