/**
 * 公共错误码常量
 * 统一管理平台各模块的业务错误码和用户可读提示
 */

const ErrorCodes = {
  // ==================== 网络层 ====================
  NETWORK_TLS_HANDSHAKE_FAILED: {
    code: 'NET_TLS_FAIL',
    message: 'TLS握手无法完成，请尝试"找IT"进行网络权限放通'
  },
  NETWORK_TIMEOUT: {
    code: 'NET_TIMEOUT',
    message: '请求超时，请检查目标服务是否可达或联系IT进行网络放通'
  },
  NETWORK_DNS_FAILED: {
    code: 'NET_DNS_FAIL',
    message: 'DNS解析失败，请检查域名配置或联系IT确认DNS服务'
  },
  NETWORK_CONNECTION_REFUSED: {
    code: 'NET_CONN_REFUSED',
    message: '连接被拒绝，目标服务可能未启动或端口不通'
  },

  // ==================== CRH 平台 ====================
  CRH_AUTH_FAILED: {
    code: 'CRH_AUTH_FAIL',
    message: 'CRH认证失败，请检查 Authorization / IPD Token 配置'
  },
  CRH_FORBIDDEN: {
    code: 'CRH_FORBIDDEN',
    message: 'CRH权限不足，请检查 IPD Token 是否有对应接口权限'
  },

  // ==================== HCI 平台 ====================
  HCI_LOGIN_FAILED: {
    code: 'HCI_LOGIN_FAIL',
    message: 'HCI登录失败，请检查集群密码是否正确'
  },
  HCI_SESSION_EXPIRED: {
    code: 'HCI_SESSION_EXPIRED',
    message: 'HCI会话已过期，已自动重新登录'
  },

  // ==================== SCP 平台 ====================
  SCP_LOGIN_FAILED: {
    code: 'SCP_LOGIN_FAIL',
    message: 'SCP登录失败，请检查集群密码是否正确'
  }
};

/**
 * 判断网络错误类型
 * 根据错误消息特征识别 TLS 握手失败、连接拒绝、DNS 失败等
 * @param {Error} error
 * @returns {object} ErrorCodes 中对应的错误码对象
 */
function classifyNetworkError(error) {
  const msg = (error.message || '').toLowerCase();

  if (msg.includes('tls') || msg.includes('ssl') || msg.includes('handshake') ||
      msg.includes('certificate') || msg.includes('EPROTO') ||
      (msg.includes('timeout') && !msg.includes('sql'))) {
    // TLS 握手类：timeout 在 HTTPS 场景下通常也是 TLS 握手失败
    // （TCP 已连接但 TLS 无响应 = TLS 握手被阻断）
    return ErrorCodes.NETWORK_TLS_HANDSHAKE_FAILED;
  }

  if (msg.includes('econnrefused') || msg.includes('connection refused')) {
    return ErrorCodes.NETWORK_CONNECTION_REFUSED;
  }

  if (msg.includes('enotfound') || msg.includes('getaddrinfo') || msg.includes('dns')) {
    return ErrorCodes.NETWORK_DNS_FAILED;
  }

  if (msg.includes('timeout') || msg.includes('timed out')) {
    return ErrorCodes.NETWORK_TIMEOUT;
  }

  return null;
}

/**
 * 生成包含错误码的用户可读错误消息
 * @param {Error} error - 原始错误
 * @param {string} context - 上下文描述（如 "CRH流水线同步"）
 * @returns {string} 格式化的错误消息
 */
function formatErrorWithCode(error, context = '') {
  const classified = classifyNetworkError(error);
  const prefix = context ? `[${context}]` : '';

  if (classified) {
    return `${prefix} ${error.message}（${classified.message}）`;
  }

  return `${prefix} ${error.message}`;
}

module.exports = { ErrorCodes, classifyNetworkError, formatErrorWithCode };
