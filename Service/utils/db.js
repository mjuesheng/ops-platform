/**
 * 数据库相关工具函数
 */

/**
 * 格式化MySQL错误信息（包含sqlMessage）
 * @param {Error} error
 * @returns {string}
 */
function formatMySqlError(error) {
  if (!error) return '未知错误';
  const msg = error.message || String(error);
  const sqlMsg = error.sqlMessage ? ` (SQL: ${error.sqlMessage})` : '';
  return msg + sqlMsg;
}

module.exports = { formatMySqlError };
