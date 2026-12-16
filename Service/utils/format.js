/**
 * 格式化工具函数
 */

/**
 * 格式化文件大小
 * @param {number} bytes
 * @returns {string}
 */
function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * HTML 实体转义
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * 告警级别→颜色映射
 * @param {string} severity - 告警级别（支持 P1-P4 或 紧急/高/中/低）
 * @returns {string} 颜色代码
 */
function severityColor(severity) {
  const s = (severity || '').toUpperCase();
  if (s.includes('P1') || s.includes('紧急')) return '#ef4444';
  if (s.includes('P2') || s.includes('高')) return '#f97316';
  if (s.includes('P3') || s.includes('中')) return '#eab308';
  if (s.includes('P4') || s.includes('低')) return '#22c55e';
  return '#64748b';
}

module.exports = { formatSize, escapeHtml, severityColor };
