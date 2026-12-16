/**
 * 日期格式化工具函数
 */

/**
 * 格式化日期为本地时间字符串 YYYY-MM-DD（避免UTC时间问题）
 * @param {Date} date
 * @returns {string}
 */
function formatLocalDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

module.exports = { formatLocalDate };
