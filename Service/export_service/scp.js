/**
 * SCP 平台服务模块
 * 封装 SCP 平台的登录、SSH 端口管理等功能
 */

const https = require('https');
const crypto = require('crypto');
const logger = require('../utils/logger');
const log = logger.createLogger('scp');
const { classifyNetworkError, formatErrorWithCode } = require('../utils/error_codes');

const ssh = require('../api_server/modules/ssh');

// 忽略自签名证书
const agent = new https.Agent({
  rejectUnauthorized: false
});

// SCP 验证码锁定错误码
const CAPTCHA_ERRCODE = '0x0200E0010007';

// 可用于中继 SCP 登录的跳板机列表（避免验证码锁定）
// 按优先级排列，越靠前越优先
const RELAY_NODES = [
  { ip: '200.201.0.7', user: 'root', password: 'Admin123.sangfornetwork', port: 22 },
];

/**
 * RSA 加密密码（与 Python 的 get_encrypt_str 一致）
 * @param {string} password - 原始密码
 * @param {string} pubKeyHex - RSA 公钥（十六进制字符串）
 * @returns {string} 加密后的密码（十六进制字符串）
 */
function encryptPassword(password, pubKeyHex) {
  // 创建 RSA 公钥
  const n = BigInt('0x' + pubKeyHex);
  const e = 65537n;

  // 将密码转换为 Buffer
  const passwordBuffer = Buffer.from(password, 'utf8');

  // RSA 加密 (PKCS#1 v1.5 padding)
  const keySize = Math.ceil(pubKeyHex.length / 2);
  const paddedBuffer = pkcs1Pad(passwordBuffer, keySize);

  // 转换为大整数
  const m = BigInt('0x' + paddedBuffer.toString('hex'));

  // 加密: c = m^e mod n（使用 BigInt 原生运算，避免精度问题）
  const c = m ** e % n;

  // 转换为十六进制字符串，确保长度正确
  let encrypted = c.toString(16);
  while (encrypted.length < keySize * 2) {
    encrypted = '0' + encrypted;
  }

  return encrypted;
}

/**
 * PKCS#1 v1.5 填充
 */
function pkcs1Pad(data, keySize) {
  const paddingLength = keySize - data.length - 3;
  const padding = Buffer.alloc(paddingLength, 0xff);

  const result = Buffer.concat([
    Buffer.from([0x00, 0x02]),
    padding,
    Buffer.from([0x00]),
    data
  ]);

  return result;
}

/**
 * 发送 HTTPS 请求
 */
async function request(url, options = {}, data = null) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);

    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port || 443,
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: options.headers || {},
      agent: agent
    };

    const req = https.request(reqOptions, (res) => {
      let body = '';
      res.on('data', (chunk) => body += chunk);
      res.on('end', () => {
        try {
          const result = JSON.parse(body);
          resolve({ status: res.statusCode, data: result, cookies: res.headers['set-cookie'] });
        } catch (e) {
          resolve({ status: res.statusCode, data: body, cookies: res.headers['set-cookie'] });
        }
      });
    });

    req.on('error', (err) => {
      const classified = classifyNetworkError(err);
      reject(classified ? new Error(formatErrorWithCode(err, 'SCP')) : err);
    });

    if (data) {
      if (typeof data === 'string') {
        req.write(data);
      } else if (options.headers?.['Content-Type']?.includes('x-www-form-urlencoded')) {
        // 对象转为 URL 编码格式
        const params = new URLSearchParams(data);
        req.write(params.toString());
      } else {
        req.write(JSON.stringify(data));
      }
    }
    req.end();
  });
}

/**
 * 登录 SCP 平台
 * @param {string} ip - SCP IP 地址
 * @param {string} user - 用户名
 * @param {string} password - 密码（SSH 密码或前台密码均可，函数会自动去掉 sangfornetwork 后缀）
 * @returns {Object} { token, cookies }
 */
async function login(ip, user, password) {
  const baseUrl = user === 'admin' ? `https://${ip}:4430` : `https://${ip}`;
  const loginUrl = `${baseUrl}/login`;

  // SCP 前台登录密码是原始密码（如 Test@123），SSH 密码则带 sangfornetwork 后缀
  // 这里统一去掉后缀，避免用 SSH 密码登录前台触发验证码锁定
  const webPassword = password.replace(/sangfornetwork$/i, '');

  log.info(`[SCP登录] 正在登录: ${loginUrl}`);

  try {
    // 新版 SCP (6120) 通过 /login-info 获取 RSA 公钥
    let pubKey = null;

    log.info(`[SCP登录] 尝试 /login-info API 获取 RSA 公钥`);
    try {
      const loginInfoResp = await request(`${baseUrl}/login-info`);
      const loginInfo = typeof loginInfoResp.data === 'string' ? JSON.parse(loginInfoResp.data) : loginInfoResp.data;
      pubKey = loginInfo?.data?.rsa_modulus;
      if (pubKey) {
        log.info(`[SCP登录] 通过 /login-info 获取到 RSA 公钥`);
      }
    } catch (e) {
      log.warn(`[SCP登录] /login-info 获取失败: ${e.message}`);
    }

    // 旧版 SCP 从登录页面 HTML 提取 RSA 公钥
    if (!pubKey) {
      log.info(`[SCP登录] 尝试从登录页面 HTML 提取 RSA 公钥`);
      const loginResp = await request(loginUrl);
      const loginHtml = loginResp.data;

      let pubKeyMatch = loginHtml.match(/RSAModulus:\s*'(.*?)'/);
      if (!pubKeyMatch) {
        pubKeyMatch = loginHtml.match(/"?rsa_modulus"?\s*:\s*"([^"]+)"/);
      }

      if (pubKeyMatch) {
        pubKey = pubKeyMatch[1];
      }
    }

    if (!pubKey) {
      throw new Error('获取 RSA 公钥失败');
    }

    log.info(`[SCP登录] 获取到 RSA 公钥`);

    // 加密密码（使用去掉后缀的 Web 密码）
    const encryptedPassword = encryptPassword(webPassword, pubKey);

    // 登录获取 token
    const ticketUrl = `${baseUrl}/ticket`;
    const ticketResp = await request(ticketUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    }, { username: user, password: encryptedPassword });

    if (!ticketResp.data || !ticketResp.data.data || !ticketResp.data.data.CSRFPreventionToken) {
      const errMsg = ticketResp.data?.message || ticketResp.data?.dbgmsg || '未知错误';
      const errCode = ticketResp.data?.errcode || '';
      // 验证码要求：连续登录失败后 SCP 会要求验证码
      if (errCode === '0x0200E0010007' || errMsg.includes('验证码')) {
        throw new Error(`登录失败：需要验证码（${errMsg}），可能是之前登录失败次数过多触发锁定`);
      }
      throw new Error(`登录失败：${errMsg} (errcode=${errCode})`);
    }

    const token = ticketResp.data.data.CSRFPreventionToken;
    const cookies = ticketResp.cookies || [];

    log.info(`[SCP登录] 登录成功`);

    return { token, cookies };
  } catch (error) {
    log.error(`[SCP登录] 登录失败: ${error.message}`);
    throw error;
  }
}

/**
 * 获取 SSH 端口状态
 * @param {string} ip - SCP IP 地址
 * @param {string} user - 用户名
 * @param {string} password - 密码
 * @returns {Object} { enabled: boolean, disable_ssh: number }
 */
async function getSshStatus(ip, user, password) {
  const baseUrl = user === 'admin' ? `https://${ip}:4430` : `https://${ip}`;

  try {
    const { token, cookies } = await login(ip, user, password);

    const url = `${baseUrl}/admin/system/remote-maintenance`;
    const cookieStr = cookies.map(c => c.split(';')[0]).join('; ');

    const resp = await request(url, {
      method: 'GET',
      headers: {
        'CSRFPreventionToken': token,
        'Cookie': cookieStr
      }
    });

    if (resp.status !== 200 || !resp.data || !resp.data.success) {
      throw new Error(resp.data?.dbgmsg || '获取 SSH 状态失败');
    }

    const disableSsh = resp.data.data?.disable_ssh;
    const enabled = disableSsh === 0;

    log.info(`[SCP] SSH 端口状态: ${enabled ? '已开启' : '已关闭'} (disable_ssh=${disableSsh})`);

    return { enabled, disable_ssh: disableSsh };
  } catch (error) {
    log.error(`[SCP] 获取 SSH 状态失败: ${error.message}`);
    throw error;
  }
}

/**
 * 开启 SSH 端口
 * @param {string} ip - SCP IP 地址
 * @param {string} user - 用户名
 * @param {string} password - 密码
 * @returns {boolean} 是否成功
 */
async function enableSsh(ip, user, password) {
  const baseUrl = user === 'admin' ? `https://${ip}:4430` : `https://${ip}`;

  try {
    const { token, cookies } = await login(ip, user, password);

    const url = `${baseUrl}/admin/system/remote-maintenance`;
    const cookieStr = cookies.map(c => c.split(';')[0]).join('; ');

    const resp = await request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CSRFPreventionToken': token,
        'Cookie': cookieStr
      }
    }, { disable_ssh: 0 });

    if (resp.status !== 200 || !resp.data || !resp.data.success) {
      throw new Error(resp.data?.dbgmsg || '开启 SSH 端口失败');
    }

    log.info(`[SCP] SSH 端口已开启`);
    return true;
  } catch (error) {
    log.error(`[SCP] 开启 SSH 端口失败: ${error.message}`);
    throw error;
  }
}

/**
 * 通过跳板机中继执行 SCP 登录和操作（绕过本机 IP 验证码锁定）
 * 使用 SSH 到跳板机，通过 python3 执行 SCP API 调用
 * @param {string} scpIp - SCP IP 地址
 * @param {string} user - SCP 用户名
 * @param {string} password - SCP 密码
 * @param {string} action - 'status' 或 'enable'
 * @returns {Object} 登录结果或 SSH 状态
 */
async function loginViaRelay(scpIp, user, password, action) {
  const webPassword = password.replace(/sangfornetwork$/i, '');
  const baseUrl = user === 'admin' ? `https://${scpIp}:4430` : `https://${scpIp}`;
  const script = `
import urllib.request, json, ssl, gzip

ctx = ssl.create_default_context()
ctx.check_hostname = False
ctx.verify_mode = ssl.CERT_NONE

def read_resp(r):
    d = r.read()
    if r.headers.get('Content-Encoding') == 'gzip':
        d = gzip.decompress(d)
    return json.loads(d)

base = '${baseUrl}'

# Get RSA modulus
resp = urllib.request.urlopen(base + '/login-info', context=ctx)
data = read_resp(resp)
rsa = data['data']['rsa_modulus']

# RSA encrypt
n = int(rsa, 16)
e = 65537
pwd = '${webPassword}'.encode('utf-8')
ks = len(rsa) // 2
padded = b'\\x00\\x02' + b'\\xff' * (ks - len(pwd) - 3) + b'\\x00' + pwd
m = int.from_bytes(padded, 'big')
c = pow(m, e, n)
enc = format(c, '0' + str(ks * 2) + 'x')

# Login
post = f'username=${user}&password={enc}'.encode()
req = urllib.request.Request(base + '/ticket', data=post,
    headers={'Content-Type': 'application/x-www-form-urlencoded'})
resp = urllib.request.urlopen(req, context=ctx)
result = read_resp(resp)
if not result.get('success'):
    print(json.dumps({'success': 0, 'message': result.get('message', 'login failed')}))
    exit(1)

token = result['data']['CSRFPreventionToken']
cookies = resp.headers.get_all('Set-Cookie') if hasattr(resp.headers, 'get_all') else [resp.headers.get('Set-Cookie', '')]
cookie_str = '; '.join([c.split(';')[0] for c in cookies if c])

action = '${action}'

if action == 'status':
    req = urllib.request.Request(base + '/admin/system/remote-maintenance',
        headers={'CSRFPreventionToken': token, 'Cookie': cookie_str})
    resp = urllib.request.urlopen(req, context=ctx)
    ssh_result = read_resp(resp)
    print(json.dumps({'success': 1, 'data': ssh_result.get('data')}))
elif action == 'enable':
    import urllib.error
    # Get current status
    req = urllib.request.Request(base + '/admin/system/remote-maintenance',
        headers={'CSRFPreventionToken': token, 'Cookie': cookie_str})
    resp = urllib.request.urlopen(req, context=ctx)
    ssh_result = read_resp(resp)
    if ssh_result.get('data', {}).get('disable_ssh') == 0:
        print(json.dumps({'success': 1, 'message': 'SSH already enabled'}))
    else:
        # Enable SSH
        post_data = json.dumps({'disable_ssh': 0}).encode()
        req = urllib.request.Request(base + '/admin/system/remote-maintenance',
            data=post_data,
            headers={'CSRFPreventionToken': token, 'Cookie': cookie_str,
                     'Content-Type': 'application/json'})
        resp = urllib.request.urlopen(req, context=ctx)
        enable_result = read_resp(resp)
        print(json.dumps({'success': enable_result.get('success', 0), 'message': enable_result.get('dbgmsg', 'ok')}))
`.trim();

  for (const relay of RELAY_NODES) {
    try {
      log.info(`[SCP中继] 尝试通过 ${relay.ip} 中继登录 ${scpIp}`);
      // Write script to relay and execute
      const b64 = Buffer.from(script).toString('base64');
      const cmd = `echo ${b64} | base64 -d > /tmp/scp_relay.py && python3 /tmp/scp_relay.py 2>&1`;
      const result = await ssh.execCommand(relay.ip, relay.user, relay.password, cmd, relay.port, 30000);

      if (result.code === 0 && result.output) {
        const parsed = JSON.parse(result.output.trim());
        if (parsed.success) {
          log.info(`[SCP中继] 通过 ${relay.ip} 操作成功`);
          return parsed;
        }
        log.warn(`[SCP中继] ${relay.ip} 返回失败: ${parsed.message}`);
      } else {
        log.warn(`[SCP中继] ${relay.ip} 执行失败: ${result.error || result.output}`);
      }
    } catch (e) {
      log.warn(`[SCP中继] ${relay.ip} 连接失败: ${e.message}`);
    }
  }

  throw new Error('所有跳板机均不可用，无法绕过验证码锁定');
}

/**
 * 确保 SSH 端口已开启，如果未开启则自动开启
 * 支持验证码锁定时通过跳板机中继操作
 * @param {string} ip - SCP IP 地址
 * @param {string} user - 用户名
 * @param {string} password - 密码
 * @returns {Object} { wasEnabled: boolean, nowEnabled: boolean }
 */
async function ensureSshEnabled(ip, user, password) {
  // 先尝试直接登录
  try {
    const status = await getSshStatus(ip, user, password);

    if (status.enabled) {
      return { wasEnabled: true, nowEnabled: true };
    }

    // SSH 未开启，尝试开启
    log.info(`[SCP] SSH 端口未开启，正在开启...`);
    await enableSsh(ip, user, password);

    return { wasEnabled: false, nowEnabled: true };
  } catch (directError) {
    // 直接登录失败，如果是验证码锁定，尝试中继
    const isCaptcha = directError.message.includes('验证码') || directError.message.includes(CAPTCHA_ERRCODE);
    if (isCaptcha) {
      log.warn(`[SCP] ${ip} 本机 IP 被验证码锁定，尝试通过跳板机中继操作...`);
      try {
        const relayResult = await loginViaRelay(ip, user, password, 'enable');
        if (relayResult.success) {
          return { wasEnabled: false, nowEnabled: true, relay: true };
        }
      } catch (relayError) {
        log.error(`[SCP] 中继操作也失败: ${relayError.message}`);
      }
    }

    throw directError;
  }
}

/**
 * 确保 SCP SSH 可连通：先探测 → 失败才开端口 → 等 3s → 重试
 * 统一封装监控部署、环境巡检、issue 生成等场景复用
 * @param {string} ip - SCP IP 地址
 * @param {string} password - SSH 密码（带或不带 sangfornetwork 后缀均可）
 * @param {object} opts
 * @param {string} opts.user - SSH 用户名，默认 'sysadm'
 * @param {number} opts.port - SSH 端口，默认 22345
 * @param {boolean} opts.tryEnable - 探测失败时是否主动开端口，默认 true
 * @param {number} opts.retryAfterMs - 开端口后等待时间（ms），默认 3000
 * @param {number} opts.probeTimeoutMs - 探测超时（ms），默认 5000
 * @param {number} opts.sshTimeoutMs - 重试 SSH 超时（ms），默认 10000
 * @param {string} opts.cmd - 探测命令，默认 'echo ok'
 * @returns {Promise<{connected: boolean, wasEnabled: boolean, nowEnabled: boolean, retryUsed: boolean}>}
 *   - connected: 最终是否连通
 *   - wasEnabled: 探测时 SSH 端口是否已开
 *   - nowEnabled: 本次是否触发了开端口动作
 *   - retryUsed: 是否走了重试
 * @throws {Error} 重试仍失败时抛出，让上层降级处理
 */
async function ensureSshConnected(ip, password, opts = {}) {
  const {
    user = 'sysadm',
    port = 22345,
    tryEnable = true,
    retryAfterMs = 3000,
    probeTimeoutMs = 5000,
    sshTimeoutMs = 10000,
    cmd = 'echo ok'
  } = opts;

  // SCP SSH 密码带 sangfornetwork 后缀，前台登录密码不带；这里统一补后缀供 SSH 使用
  const sshPassword = /sangfornetwork$/i.test(password) ? password : `${password}sangfornetwork`;

  // 探测：短超时；ssh.execCommand 在 SSH 失败时返回非 0 code 但不抛错（除非超时/启不来）
  const probe = async () => {
    const r = await ssh.execCommand(ip, user, sshPassword, cmd, port, probeTimeoutMs);
    if (r.code !== 0) {
      throw new Error(`SSH exit code=${r.code}${r.error ? `: ${r.error}` : ''}`);
    }
    return r;
  };

  try {
    await probe();
    return { connected: true, wasEnabled: true, nowEnabled: false, retryUsed: false };
  } catch (probeErr) {
    log.warn(`[SCP SSH] ${ip}:${port} 探测失败：${probeErr.message}`);
    if (!tryEnable) {
      throw probeErr;
    }
  }

  // 探测失败 → 调用 ensureSshEnabled 主动开端口（前台 admin 用户）
  let enableResult = { wasEnabled: false, nowEnabled: false };
  try {
    enableResult = await ensureSshEnabled(ip, 'admin', password);
  } catch (enableErr) {
    log.error(`[SCP SSH] ${ip} 开端口失败：${enableErr.message}`);
    throw enableErr;
  }

  // 等待端口生效
  if (retryAfterMs > 0) {
    await new Promise(r => setTimeout(r, retryAfterMs));
  }

  // 重试 SSH
  try {
    const r = await ssh.execCommand(ip, user, sshPassword, cmd, port, sshTimeoutMs);
    if (r.code !== 0) {
      throw new Error(`SSH exit code=${r.code}${r.error ? `: ${r.error}` : ''}`);
    }
    return {
      connected: true,
      wasEnabled: enableResult.wasEnabled,
      nowEnabled: enableResult.nowEnabled,
      retryUsed: true
    };
  } catch (retryErr) {
    log.error(`[SCP SSH] ${ip}:${port} 重试仍失败：${retryErr.message}`);
    throw retryErr;
  }
}

module.exports = {
  login,
  getSshStatus,
  enableSsh,
  ensureSshEnabled,
  ensureSshConnected
};