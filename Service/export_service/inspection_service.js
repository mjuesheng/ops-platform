/**
 * 巡检服务模块
 * 用JS实现Python脚本的巡检逻辑
 * 支持 HCI 和 SCP 环境的日志采集和去重
 */

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const { classifyNetworkError, formatErrorWithCode } = require('../utils/error_codes');
const { Client } = require('ssh2');
const logger = require('../utils/logger');
const log = logger.createLogger('inspection');
const logProcessor = require('./log_processor');
const scp = require('./scp');
const hardwareDb = require('./hardware_db');

// ==================== SSH工具函数 ====================

/**
 * 通过SSH执行命令
 * @param {string} host - 主机IP
 * @param {number} port - SSH端口
 * @param {string} username - 用户名
 * @param {string} password - 密码
 * @param {string} command - 要执行的命令
 * @returns {Promise<string>} 命令输出
 */
function sshExec(host, port, username, password, command) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    const timeout = setTimeout(() => {
      conn.end();
      reject(new Error('SSH连接超时'));
    }, 10000);

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timeout);
          conn.end();
          return reject(err);
        }
        let output = '';
        let stderr = '';
        stream.on('data', data => output += data.toString());
        stream.stderr.on('data', data => stderr += data.toString());
        stream.on('close', () => {
          clearTimeout(timeout);
          conn.end();
          resolve(output.trim() || stderr.trim());
        });
      });
    }).on('error', err => {
      clearTimeout(timeout);
      reject(err);
    }).connect({
      host,
      port: port || 22,
      username,
      password,
      readyTimeout: 10000
    });
  });
}

/**
 * 获取HCI版本信息
 * @param {string} ip - 环境IP
 * @param {string} frontPassword - 前台密码
 * @param {number} sshPort - SSH端口（默认22）
 * @param {string} sshUser - SSH用户（默认root）
 * @returns {Promise<string>} HCI版本信息
 */
async function getHciVersionInfo(ip, frontPassword, sshPort = 22, sshUser = 'root') {
  // 密码 = 前台密码 + sangfornetwork
  const password = frontPassword.includes('sangfornetwork') ? frontPassword : `${frontPassword}sangfornetwork`;

  // 集群 IP / 节点 IP 列表（从 hardware_db 取，供 issue 模板 2.1 段展示）
  const ipLines = [];
  try {
    ipLines.push(`集群IP: ${ip}`);
    const nodeIps = await hardwareDb.getClusterNodeIps(ip);
    if (nodeIps) {
      const ipList = String(nodeIps).split(',').map(s => s.trim()).filter(Boolean);
      if (ipList.length > 0) {
        ipLines.push(`集群节点IP: ${ipList.join('、')}`);
      }
    }
  } catch (e) {
    log.warn(`[HCI] 获取集群/节点IP失败: ${e.message}`);
  }

  try {
    const results = [...ipLines];

    // 获取/sf/version
    const version = await sshExec(ip, sshPort, sshUser, password, 'cat /sf/version 2>/dev/null || echo ""');
    if (version) results.push(version);

    // 获取Bello ID
    const buildId = await sshExec(ip, sshPort, sshUser, password, 'echo -n "Bello ID:" $(cat /boot/firmware/current/package/meta-inf/build-id 2>/dev/null) || echo ""');
    if (buildId && buildId !== 'Bello ID:') results.push(buildId);

    // 获取内核信息
    const kernel = await sshExec(ip, sshPort, sshUser, password, 'echo -n "内核信息:" $(uname -a)');
    if (kernel && kernel !== '内核信息:') results.push(kernel);

    return results.length > 0 ? results.join('  \n') : '无法获取HCI版本信息';
  } catch (e) {
    log.warn(`[HCI] 获取版本信息失败: ${e.message}`);
    return [...ipLines, `获取失败: ${e.message}`].join('  \n');
  }
}

/**
 * 解析 stat 输出为 core 文件数组（格式: size timestamp filepath，每行一个文件）
 */
function parseStatCoreOutput(output, nodeIp) {
  const cores = [];
  if (!output || !output.trim()) return cores;
  for (const line of output.trim().split('\n')) {
    // 格式: size timestamp filepath
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 3) {
      const size = parseInt(parts[0]) || 0;
      const fileTime = parts[1];
      const filepath = parts.slice(2).join(' ');
      const filename = filepath.split('/').pop();
      cores.push({
        file_name: filename,
        file_path: filepath,
        file_size: size,
        file_time: fileTime ? new Date(parseInt(fileTime) * 1000).toISOString() : null,
        hostname: nodeIp
      });
    }
  }
  return cores;
}

// 查找应用/内核core文件并输出 size mtime path（内核core原先用 ls -la 不带时间，
// 导致内核core始终缺少 file_time 被日期区间过滤掉）
const APP_CORE_CMD = `for f in $(find /sf/data/local/dump /sf/data/local/kdump /sf/log/kdump -name "core-*" -o -name "*.core" -o -name "*.dump" 2>/dev/null | head -50); do stat -c "%s %Y %n" "$f" 2>/dev/null; done`;
const KERNEL_CORE_CMD = `for f in /sf/data/local/kdump/*.core /sf/data/local/kdump/vmcore*; do [ -f "$f" ] && stat -c "%s %Y %n" "$f" 2>/dev/null; done; true`;

/**
 * 获取HCI环境的Core文件列表
 * 集群IP是浮动IP，可能漂移到任意物理节点，仅扫描浮动IP会漏掉其他节点本地盘上的core，
 * 因此从 hardware_db 取全部物理节点IP逐台扫描（取不到节点列表时回退为仅扫描环境IP）。
 * @param {string} ip - 环境IP（集群浮动IP）
 * @param {string} password - SSH密码
 * @returns {Promise<{app_cores: Array, kernel_cores: Array, error: string|null}>}
 *          error 非空表示有节点扫描失败，结果可能不完整（不能当作"无core文件"处理）
 */
async function getCoreFiles(ip, password) {
  // 密码需要加 sangfornetwork 后缀
  const sshPassword = password.includes('sangfornetwork') ? password : `${password}sangfornetwork`;

  // 解析待扫描节点列表：优先用集群物理节点，失败/为空时回退为环境IP本身
  let targetIps = [ip];
  try {
    const nodeIps = await hardwareDb.getClusterNodeIps(ip);
    const list = nodeIps ? String(nodeIps).split(',').map(s => s.trim()).filter(Boolean) : [];
    if (list.length > 0) {
      targetIps = [...new Set(list)];
    }
  } catch (e) {
    log.warn(`[Core文件] 获取集群节点IP失败，回退为仅扫描 ${ip}: ${e.message}`);
  }

  const app_cores = [];
  const kernel_cores = [];
  const failures = [];

  // 逐节点扫描（并行），单节点失败不影响其他节点
  await Promise.all(targetIps.map(async (nodeIp) => {
    try {
      const [appOut, kernelOut] = await Promise.all([
        sshExec(nodeIp, 22, 'root', sshPassword, APP_CORE_CMD),
        sshExec(nodeIp, 22, 'root', sshPassword, KERNEL_CORE_CMD)
      ]);
      app_cores.push(...parseStatCoreOutput(appOut, nodeIp));
      kernel_cores.push(...parseStatCoreOutput(kernelOut, nodeIp));
    } catch (e) {
      failures.push(`${nodeIp}: ${e.message}`);
      log.warn(`[Core文件] 节点 ${nodeIp} 获取失败: ${e.message}`);
    }
  }));

  // 全部节点都失败时回退尝试环境IP本身（节点表可能过期，浮动IP通常仍可达）
  let fallbackNote = null;
  if (failures.length > 0 && failures.length === targetIps.length && !targetIps.includes(ip)) {
    try {
      const [appOut, kernelOut] = await Promise.all([
        sshExec(ip, 22, 'root', sshPassword, APP_CORE_CMD),
        sshExec(ip, 22, 'root', sshPassword, KERNEL_CORE_CMD)
      ]);
      app_cores.push(...parseStatCoreOutput(appOut, ip));
      kernel_cores.push(...parseStatCoreOutput(kernelOut, ip));
      fallbackNote = `集群节点全部扫描失败，已回退扫描环境IP ${ip}（仅覆盖浮动IP所在节点）`;
    } catch (e) {
      failures.push(`${ip}: ${e.message}`);
    }
  }

  // 任一节点扫描失败 → 结果不完整，向上层报错（不能静默当成"无core文件"）
  let error = null;
  if (failures.length > 0) {
    const detail = failures.join('; ');
    error = fallbackNote ? `${fallbackNote}；失败节点: ${detail}` : `节点扫描失败（${detail}），结果可能不完整`;
    log.warn(`[Core文件] ${error}`);
  }

  return { app_cores, kernel_cores, error };
}

/**
 * 获取SCP环境的Core文件列表
 * SCP 虚拟节点的 22345 端口不保证可达，保持仅扫描环境IP本身
 * @param {string} ip - 环境IP
 * @param {string} password - SSH密码
 * @returns {Promise<{app_cores: Array, kernel_cores: Array, error: string|null}>}
 */
async function getCoreFilesScp(ip, password) {
  const sshPassword = password.includes("sangfornetwork") ? password : `${password}sangfornetwork`;
  const app_cores = [];
  const kernel_cores = [];

  try {
    const sshPort = 22345;
    const sshUser = "sysadm";

    // 先确保 SSH 端口已开启（探测→失败才开端口→等3s→重试）
    await scp.ensureSshConnected(ip, password, {
      user: sshUser,
      port: sshPort,
      cmd: 'echo ok',
      probeTimeoutMs: 5000,
      sshTimeoutMs: 10000,
      retryAfterMs: 3000
    });

    const appCoreOutput = await sshExec(ip, sshPort, sshUser, sshPassword, APP_CORE_CMD);
    const kernelCoreOutput = await sshExec(ip, sshPort, sshUser, sshPassword, KERNEL_CORE_CMD);

    app_cores.push(...parseStatCoreOutput(appCoreOutput, ip));
    kernel_cores.push(...parseStatCoreOutput(kernelCoreOutput, ip));

    return { app_cores, kernel_cores, error: null };
  } catch (e) {
    log.warn(`[Core文件] SCP获取失败: ${e.message}`);
    return { app_cores, kernel_cores, error: e.message };
  }
}

/**
 * 获取SCP版本信息
 * @param {string} ip - 环境IP
 * @param {string} frontPassword - 前台密码
 * @param {number} sshPort - SSH端口（默认22345）
 * @param {string} sshUser - SSH用户（默认sysadm）
 * @returns {Promise<string>} SCP版本信息
 */
async function getScpVersionInfo(ip, frontPassword, sshPort = 22345, sshUser = 'sysadm') {
  // 密码 = 前台密码 + sangfornetwork
  const password = frontPassword.includes('sangfornetwork') ? frontPassword : `${frontPassword}sangfornetwork`;

  try {
    // 先确保 SSH 端口已开启（探测→失败才开端口→等3s→重试）
    await scp.ensureSshConnected(ip, frontPassword, {
      user: sshUser,
      port: sshPort,
      cmd: 'echo ok',
      probeTimeoutMs: 5000,
      sshTimeoutMs: 10000,
      retryAfterMs: 3000
    });

    const results = [];

    // 获取/sf/version
    const version = await sshExec(ip, sshPort, sshUser, password, 'cat /sf/version 2>/dev/null || echo ""');
    if (version) results.push(version);

    // 获取包信息
    const pkgDesc = await sshExec(ip, sshPort, sshUser, password, 'echo -n "包信息:" $(cat /boot/firmware/current/package/meta-inf/desc 2>/dev/null) || echo ""');
    if (pkgDesc && pkgDesc !== '包信息:') results.push(pkgDesc);

    return results.length > 0 ? results.join('  \n') : '无法获取SCP版本信息';
  } catch (e) {
    log.warn(`[SCP] 获取版本信息失败: ${e.message}`);
    return `获取失败: ${e.message}`;
  }
}

// ==================== 工具函数 ====================

/**
 * RSA加密字符串
 * @param {string} plainText - 原始字符串
 * @param {string} pubKeyHex - 十六进制格式的RSA公钥模数
 * @returns {string} 加密后的十六进制字符串
 */
function rsaEncrypt(plainText, pubKeyHex) {
  // 将十六进制公钥转为Buffer
  const modulus = Buffer.from(pubKeyHex, 'hex');
  const exponent = 65537; // 公共指数

  // 构建RSA公钥的DER格式
  const derModulus = derEncodeInteger(modulus);
  const derExponent = derEncodeInteger(integerToBuffer(exponent));
  const sequence = Buffer.concat([
    Buffer.from([0x30]), // SEQUENCE tag
    derEncodeLength(derModulus.length + derExponent.length),
    derModulus,
    derExponent
  ]);

  // 创建PEM格式的公钥
  const base64Key = sequence.toString('base64');
  const pemKey = `-----BEGIN RSA PUBLIC KEY-----\n${base64Key.match(/.{1,64}/g).join('\n')}\n-----END RSA PUBLIC KEY-----`;

  // 使用crypto进行加密 (PKCS#1 v1.5填充，与Python rsa库默认一致)
  const encrypted = crypto.publicEncrypt(
    {
      key: pemKey,
      padding: crypto.constants.RSA_PKCS1_PADDING
    },
    Buffer.from(plainText, 'utf8')
  );

  // 转换为十六进制字符串
  return encrypted.toString('hex');
}

/**
 * 整数转Buffer
 */
function integerToBuffer(num) {
  const bytes = [];
  while (num > 0) {
    bytes.unshift(num & 0xff);
    num >>= 8;
  }
  return Buffer.from(bytes);
}

/**
 * DER编码整数
 */
function derEncodeInteger(buffer) {
  // 如果最高位是1，需要在前面加0x00
  if (buffer[0] & 0x80) {
    buffer = Buffer.concat([Buffer.from([0x00]), buffer]);
  }
  return Buffer.concat([
    Buffer.from([0x02]), // INTEGER tag
    derEncodeLength(buffer.length),
    buffer
  ]);
}

/**
 * DER编码长度
 */
function derEncodeLength(length) {
  if (length < 128) {
    return Buffer.from([length]);
  }
  const lenBytes = [];
  let temp = length;
  while (temp > 0) {
    lenBytes.unshift(temp & 0xff);
    temp >>= 8;
  }
  return Buffer.concat([
    Buffer.from([0x80 | lenBytes.length]),
    Buffer.from(lenBytes)
  ]);
}

/**
 * 日期字符串转时间戳
 * 支持: YYYYMMDD, YYYY-MM-DD, YYYY-MM-DD HH:MM:SS
 */
function dateToTimestamp(dateStr) {
  if (!dateStr) return null;

  // 如果已经是数字时间戳
  if (/^\d+$/.test(dateStr) && dateStr.length > 8) {
    return parseInt(dateStr);
  }

  let date;

  // YYYYMMDD格式
  if (/^\d{8}$/.test(dateStr)) {
    const year = parseInt(dateStr.substring(0, 4));
    const month = parseInt(dateStr.substring(4, 6)) - 1;
    const day = parseInt(dateStr.substring(6, 8));
    date = new Date(year, month, day);
  }
  // YYYY-MM-DD HH:MM:SS
  else if (dateStr.includes('-') && dateStr.includes(':')) {
    date = new Date(dateStr);
  }
  // YYYY-MM-DD
  else if (dateStr.includes('-')) {
    date = new Date(dateStr + ' 00:00:00');
  }
  else {
    throw new Error(`不支持的日期格式: ${dateStr}`);
  }

  return Math.floor(date.getTime() / 1000);
}

/**
 * 发送HTTPS请求
 * @param {string} urlStr - 请求URL
 * @param {object} options - 请求选项
 * @param {object} data - POST数据
 * @param {object} cookieJar - 用于存储和发送cookies的对象
 * @param {string} requestName - 请求名称（用于日志标识）
 */
function sendRequest(urlStr, options = {}, data = null, cookieJar = null, requestName = '') {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const protocol = url.protocol === 'https:' ? https : http;

    // 构建请求头，包含cookies
    const headers = { ...(options.headers || {}) };
    if (cookieJar && Object.keys(cookieJar).length > 0) {
      const cookieStr = Object.entries(cookieJar)
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
      headers['Cookie'] = cookieStr;
    }

    // 如果有POST数据，计算Content-Length
    let postData = null;
    if (data && options.method !== 'GET') {
      if (typeof data === 'object') {
        postData = JSON.stringify(data);
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      } else {
        postData = data;
      }
      headers['Content-Length'] = Buffer.byteLength(postData);
    }

    const reqOptions = {
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers: headers,
      rejectUnauthorized: false  // 忽略SSL证书验证
    };

    const req = protocol.request(reqOptions, (res) => {
      // 记录响应头信息，便于调试
      log.info(`[${requestName || 'API'}] 响应状态: ${res.statusCode}, Content-Encoding: ${res.headers['content-encoding'] || '无'}, Content-Length: ${res.headers['content-length'] || '未知'}`);

      // 提取响应中的cookies
      if (cookieJar !== null) {
        const setCookie = res.headers['set-cookie'];
        if (setCookie) {
          setCookie.forEach(c => {
            const match = c.match(/^([^=]+)=([^;]+)/);
            if (match) {
              cookieJar[match[1]] = match[2];
            }
          });
        }
      }

      // 处理可能的gzip压缩响应
      let stream = res;
      const contentEncoding = res.headers['content-encoding'];
      if (contentEncoding === 'gzip' || contentEncoding === 'deflate') {
        log.info(`[${requestName || 'API'}] 需要解压响应, encoding=${contentEncoding}`);
        stream = contentEncoding === 'gzip'
          ? res.pipe(zlib.createGunzip())
          : res.pipe(zlib.createInflate());
        stream.on('error', (err) => {
          log.error(`[${requestName || 'API'}] 解压响应失败: ${err.message}`);
          reject(new Error(formatErrorWithCode(err, requestName || 'API')));
        });
      }

      const chunks = [];
      stream.on('data', (chunk) => {
        log.debug(`[${requestName || 'API'}] 收到数据块: ${chunk.length}字节`);
        chunks.push(chunk);
      });
      stream.on('end', () => {
        // 合并所有chunk并转换为字符串
        const buffer = Buffer.concat(chunks);
        const body = buffer.toString('utf8');
        log.info(`[${requestName || 'API'}] 响应体大小: ${buffer.length}字节, 内容预览: ${body.substring(0, 100) || '(空)'}`);
        // 构建结构化错误信息
        const buildError = (statusCode, responseBody, parseError = null) => {
          const errorInfo = {
            statusCode,
            url: urlStr,
            method: reqOptions.method,
            requestName,
            rawBody: responseBody.substring(0, 1000), // 截取前1000字符避免日志过长
            parseError: parseError ? parseError.message : null
          };

          // 尝试从响应中提取错误信息
          let errorMsg = `HTTP ${statusCode}`;
          if (responseBody) {
            try {
              const parsed = JSON.parse(responseBody);
              errorInfo.responseData = parsed;
              errorMsg = parsed.message || parsed.dbgmsg || parsed.error || errorMsg;
            } catch (e) {
              // 响应不是JSON，尝试提取HTML中的错误信息
              const htmlMatch = responseBody.match(/<title>([^<]+)</i);
              if (htmlMatch) {
                errorMsg = htmlMatch[1];
              }
            }
          }

          // 记录完整错误信息到日志
          log.error(`[${requestName || 'API'}] 请求失败: ${errorMsg}`);
          log.error(`[${requestName || 'API'}] 详细信息: statusCode=${statusCode}, url=${urlStr}`);

          // 始终记录响应体状态，便于调试
          if (responseBody && responseBody.length > 0) {
            log.error(`[${requestName || 'API'}] 响应体(前1000字符): ${errorInfo.rawBody}`);
          } else {
            log.error(`[${requestName || 'API'}] 响应体为空`);
          }

          // 如果有解析后的响应数据，也记录下来
          if (errorInfo.responseData) {
            log.error(`[${requestName || 'API'}] 解析后的响应: ${JSON.stringify(errorInfo.responseData)}`);
          }

          // 返回结构化错误对象
          const error = new Error(errorMsg);
          error.details = errorInfo;
          return error;
        };

        try {
          const result = body ? JSON.parse(body) : {};
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(result);
          } else {
            reject(buildError(res.statusCode, body));
          }
        } catch (e) {
          // JSON解析失败，保留原始响应
          reject(buildError(res.statusCode, body, e));
        }
      });
    });

    req.on('error', (err) => {
      const classified = classifyNetworkError(err);
      const classifiedErr = classified ? new Error(formatErrorWithCode(err, requestName || 'API')) : err;
      log.error(`[${requestName || 'API'}] 网络错误: ${classifiedErr.message}, url=${urlStr}`);
      reject(classifiedErr);
    });
    req.setTimeout(60000, () => {
      req.destroy();
      const timeoutErr = new Error(formatErrorWithCode(new Error('请求超时'), requestName || 'API'));
      log.error(`[${requestName || 'API'}] 请求超时: url=${urlStr}`);
      reject(timeoutErr);
    });

    // 发送POST数据（使用预先计算好的postData和Content-Length）
    if (postData) {
      req.write(postData);
    }
    req.end();
  });
}

/**
 * 判断错误是否为认证失败
 * @param {Error} error - 错误对象
 * @returns {boolean} 是否为认证失败
 */
function isAuthError(error) {
  if (!error) return false;

  const msg = error.message || '';
  const statusCode = error.details?.statusCode || 0;

  // 检查HTTP状态码（400=请求格式错误，401=未授权，403=禁止访问）
  if (statusCode === 400 || statusCode === 401 || statusCode === 403) {
    return true;
  }

  // 检查错误消息关键词
  const authKeywords = ['登录', '认证', 'authentication', 'login', 'unauthorized', ' forbidden', '用户名', '密码', 'password'];
  for (const keyword of authKeywords) {
    if (msg.toLowerCase().includes(keyword.toLowerCase())) {
      return true;
    }
  }

  return false;
}

// ==================== HCI Session ====================

class HciSession {
  // 会话池：key = "hci:ip:user"，value = { session, lastActive }
  static _pool = new Map();
  static SESSION_TTL_MS = 30 * 60 * 1000; // 30 分钟

  static getSession(ip, user, password) {
    const key = `hci:${ip}:${user}`;
    const entry = HciSession._pool.get(key);
    if (entry && Date.now() - entry.lastActive < HciSession.SESSION_TTL_MS && entry.session._loggedIn) {
      entry.lastActive = Date.now();
      return entry.session;
    }
    const session = new HciSession(ip, user, password);
    HciSession._pool.set(key, { session, lastActive: Date.now() });
    return session;
  }

  static invalidate(ip, user) {
    if (user) {
      HciSession._pool.delete(`hci:${ip}:${user}`);
    } else {
      for (const key of HciSession._pool.keys()) {
        if (key.startsWith(`hci:${ip}:`)) HciSession._pool.delete(key);
      }
    }
  }

  constructor(ip, user, password) {
    this.ip = ip;
    this.user = user;
    this.password = password;
    this.cookies = {};
    this.tokenHeader = {};
    this._loggedIn = false;
  }

  async login() {
    if (this._loggedIn) return { cookies: this.cookies, tokenHeader: this.tokenHeader };

    const baseUrl = `https://${this.ip}`;
    const loginPageUrl = `${baseUrl}/login`;
    const loginUrl = `${baseUrl}/vapi/extjs/access/ticket`;
    const secretUrl = `${baseUrl}/vapi/json/access/secret`;

    log.info(`[HCI] 正在登录: ${loginPageUrl}`);

    // 获取登录页面和RSA公钥
    const loginHtml = await this._fetchPage(loginPageUrl);
    log.info(`[HCI] 登录页面长度: ${loginHtml.length}`);

    const rsaMatch = loginHtml.match(/RSAModulus\s*:\s*"([^"]+)"/);
    if (!rsaMatch) {
      throw new Error('获取RSA公钥失败');
    }
    const pubRsaKey = rsaMatch[1];
    log.info(`[HCI] RSA公钥长度: ${pubRsaKey.length}, 前50字符: ${pubRsaKey.substring(0, 50)}...`);

    // 获取secret
    const secretResult = await sendRequest(secretUrl, { method: 'GET' }, null, this.cookies, 'HCI获取secret');
    const secret = secretResult.data?.secret || '';
    log.info(`[HCI] secret: ${secret}`);
    log.info(`[HCI] 当前cookies: ${JSON.stringify(this.cookies)}`);

    // 加密密码并登录
    const encryptedPassword = rsaEncrypt(this.password, pubRsaKey);
    log.info(`[HCI] 加密后密码长度: ${encryptedPassword.length}, 前50字符: ${encryptedPassword.substring(0, 50)}...`);

    const loginData = `username=${this.user}&password=${encryptedPassword}&secret=${secret}&hardware=&certinfo=`;
    log.info(`[HCI] 登录数据长度: ${loginData.length}, username=${this.user}`);

    const loginResult = await sendRequest(loginUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    }, loginData, this.cookies, 'HCI登录');

    if (loginResult.success !== 1) {
      HciSession._pool.delete(`hci:${this.ip}:${this.user}`);
      throw new Error(`登录失败: ${JSON.stringify(loginResult)}`);
    }

    this.tokenHeader = {
      'Accept-Language': 'zh_CN',
      'CSRFPreventionToken': loginResult.data?.CSRFPreventionToken || ''
    };

    this._loggedIn = true;
    const entry = HciSession._pool.get(`hci:${this.ip}:${this.user}`);
    if (entry) entry.lastActive = Date.now();

    log.info(`[HCI] 登录成功: ${this.ip}`);
    return { cookies: this.cookies, tokenHeader: this.tokenHeader };
  }

  async _fetchPage(url) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (req) req.destroy();
        if (err) reject(err); else resolve(val);
      };
      const timer = setTimeout(() => done(new Error(`_fetchPage 请求超时: ${url}`)), 30000);
      const req = https.get(url, { rejectUnauthorized: false }, (res) => {
        // 保存cookies
        const setCookie = res.headers['set-cookie'];
        if (setCookie) {
          setCookie.forEach(c => {
            const match = c.match(/^([^=]+)=([^;]+)/);
            if (match) {
              this.cookies[match[1]] = match[2];
            }
          });
        }

        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => done(null, body));
        res.on('error', err => done(err));
      }).on('error', err => done(err));
    });
  }

  getHeaders() {
    const cookieStr = Object.entries(this.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    return {
      ...this.tokenHeader,
      'Cookie': cookieStr
    };
  }
}

// ==================== SCP Session ====================

class ScpSession {
  // 会话池：key = "scp:ip:user"，value = { session, lastActive }
  static _pool = new Map();
  static SESSION_TTL_MS = 30 * 60 * 1000; // 30 分钟

  static getSession(ip, user, password) {
    const key = `scp:${ip}:${user}`;
    const entry = ScpSession._pool.get(key);
    if (entry && Date.now() - entry.lastActive < ScpSession.SESSION_TTL_MS && entry.session._loggedIn) {
      entry.lastActive = Date.now();
      return entry.session;
    }
    const session = new ScpSession(ip, user, password);
    ScpSession._pool.set(key, { session, lastActive: Date.now() });
    return session;
  }

  static invalidate(ip, user) {
    if (user) {
      ScpSession._pool.delete(`scp:${ip}:${user}`);
    } else {
      for (const key of ScpSession._pool.keys()) {
        if (key.startsWith(`scp:${ip}:`)) ScpSession._pool.delete(key);
      }
    }
  }

  constructor(ip, user, password) {
    this.ip = ip;
    this.user = user;
    this.password = password;
    this.cookies = {};
    this.tokenHeader = {};
    this._loggedIn = false;
  }

  async login() {
    if (this._loggedIn) return { cookies: this.cookies, tokenHeader: this.tokenHeader };

    const port = this.user === 'admin' ? 4430 : 443;
    const baseUrl = `https://${this.ip}:${port}`;
    const loginUrl = `${baseUrl}/login`;
    const loginUrl6120 = `${baseUrl}/login-info`;
    const ticketUrl = `${baseUrl}//ticket`;

    log.info(`[SCP] 正在登录: ${loginUrl}`);

    // 获取RSA公钥
    let pubRsaKey = null;

    try {
      const loginHtml = await this._fetchPage(loginUrl);
      const rsaMatch = loginHtml.match(/RSAModulus:\s*'([^']+)'/);
      if (rsaMatch) {
        pubRsaKey = rsaMatch[1];
      }
    } catch (e) {
      log.warn(`[SCP] 尝试6120版本URL: ${loginUrl6120}`);
    }

    if (!pubRsaKey) {
      const loginHtml = await this._fetchPage(loginUrl6120);
      const rsaMatch = loginHtml.match(/"?rsa_modulus"?\s*:\s*"([^"]+)"/);
      if (rsaMatch) {
        pubRsaKey = rsaMatch[1];
      }
    }

    if (!pubRsaKey) {
      throw new Error('获取RSA公钥失败');
    }

    // 加密密码并登录
    const encryptedPassword = rsaEncrypt(this.password, pubRsaKey);
    const loginData = `username=${this.user}&password=${encryptedPassword}`;

    const loginResult = await sendRequest(ticketUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded'
      }
    }, loginData, this.cookies, 'SCP登录');

    if (!loginResult.data || !loginResult.data.CSRFPreventionToken) {
      ScpSession._pool.delete(`scp:${this.ip}:${this.user}`);
      throw new Error(`登录失败: ${JSON.stringify(loginResult)}`);
    }

    this.tokenHeader = {
      'Accept-Language': 'zh_CN',
      'CSRFPreventionToken': loginResult.data.CSRFPreventionToken
    };

    this._loggedIn = true;
    const entry = ScpSession._pool.get(`scp:${this.ip}:${this.user}`);
    if (entry) entry.lastActive = Date.now();

    log.info(`[SCP] 登录成功: ${this.ip}`);
    return { cookies: this.cookies, tokenHeader: this.tokenHeader };
  }

  async _fetchPage(url) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (req) req.destroy();
        if (err) reject(err); else resolve(val);
      };
      const timer = setTimeout(() => done(new Error(`_fetchPage 请求超时: ${url}`)), 30000);
      const req = https.get(url, { rejectUnauthorized: false }, (res) => {
        const setCookie = res.headers['set-cookie'];
        if (setCookie) {
          setCookie.forEach(c => {
            const match = c.match(/^([^=]+)=([^;]+)/);
            if (match) {
              this.cookies[match[1]] = match[2];
            }
          });
        }

        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => done(null, body));
        res.on('error', err => done(err));
      }).on('error', err => done(err));
    });
  }

  getHeaders() {
    const cookieStr = Object.entries(this.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    return {
      ...this.tokenHeader,
      'Cookie': cookieStr
    };
  }
}

// ==================== HCI API ====================

class HciApi {
  constructor(ip, user, password) {
    this.session = HciSession.getSession(ip, user, password);
    this.baseUrl = `https://${ip}`;
    this.loggedIn = false;
  }

  async ensureLogin() {
    if (!this.loggedIn) {
      await this.session.login();
      this.loggedIn = true;
    }
  }

  async getUlog(starttime, endtime, start = 0, limit = 500, extraParams = {}) {
    await this.ensureLogin();

    const startTs = dateToTimestamp(starttime);
    const endTs = dateToTimestamp(endtime);

    const params = new URLSearchParams({
      starttime: startTs,
      endtime: endTs,
      start: start,
      limit: limit,
      ...extraParams
    });

    const url = `${this.baseUrl}/vapi/extjs/log/all?${params.toString()}`;

    log.info(`[HCI] 请求ulog URL: ${url}`);
    const result = await sendRequest(url, {
      method: 'GET',
      headers: this.session.tokenHeader
    }, null, this.session.cookies, 'HCI获取ulog');

    return result;
  }

  async getAllUlog(starttime, endtime, extraParams = {}) {
    await this.ensureLogin();

    const limit = 500;
    const firstResult = await this.getUlog(starttime, endtime, 0, limit, extraParams);

    if (!firstResult || !firstResult.data) {
      log.error('[HCI] 获取ulog失败，返回结果格式不正确');
      return null;
    }

    const total = firstResult.data.total || 0;
    log.info(`[HCI] 总共有 ${total} 条ulog数据`);

    let allData = firstResult.data.data || [];

    if (total > limit) {
      const pages = Math.ceil(total / limit);
      for (let page = 1; page < pages; page++) {
        const start = page * limit;
        log.info(`[HCI] 获取第 ${page + 1} 页数据`);

        const pageResult = await this.getUlog(starttime, endtime, start, limit, extraParams);
        if (pageResult && pageResult.data && pageResult.data.data) {
          allData = allData.concat(pageResult.data.data);
        }
      }
    }

    return {
      data: {
        data: allData,
        total: total,
        start: 0,
        limit: total
      }
    };
  }

  async getAlert(starttime, endtime) {
    await this.ensureLogin();

    const startTs = dateToTimestamp(starttime);
    const endTs = dateToTimestamp(endtime);

    const params = new URLSearchParams({
      mark_read: '0,2',
      distinct: 0,
      start: 0,
      limit: 200,
      order_filed: 'start',
      direct: 'DESC',
      starttime: startTs,
      endtime: endTs
    });

    const url = `${this.baseUrl}/vapi/extjs/log/alert/all?${params.toString()}`;

    log.info(`[HCI] 请求告警 URL: ${url}`);
    const result = await sendRequest(url, {
      method: 'GET',
      headers: this.session.tokenHeader
    }, null, this.session.cookies, 'HCI获取告警');

    return result;
  }

  async getBanner() {
    await this.ensureLogin();

    const url = `${this.baseUrl}/vapi/extjs/cluster/banners`;

    log.info(`[HCI] 请求banner URL: ${url}`);
    const result = await sendRequest(url, {
      method: 'GET',
      headers: this.session.tokenHeader
    }, null, this.session.cookies, 'HCI获取banner');

    return result;
  }
}

// ==================== SCP API ====================

class ScpApi {
  constructor(ip, user, password) {
    this.session = ScpSession.getSession(ip, user, password);
    this.user = user;
    this.baseUrl = `https://${ip}:${user === 'admin' ? 4430 : 443}`;
    this.loggedIn = false;
  }

  async ensureLogin() {
    if (!this.loggedIn) {
      await this.session.login();
      this.loggedIn = true;
    }
  }

  async getUlog(starttime, endtime, start = 0, limit = 500) {
    await this.ensureLogin();

    const startTs = dateToTimestamp(starttime);
    const endTs = dateToTimestamp(endtime);

    const params = new URLSearchParams({
      starttime: startTs,
      endtime: endTs,
      start: start,
      limit: limit
    });

    // SCP API路径: /{user}/ulogs
    const url = `${this.baseUrl}/${this.user}/ulogs?${params.toString()}`;
    log.info(`[SCP] 请求ulog URL: ${url}`);

    const result = await sendRequest(url, {
      method: 'GET',
      headers: this.session.tokenHeader
    }, null, this.session.cookies, 'SCP获取ulog');

    return result;
  }

  async getAllUlog(starttime, endtime) {
    const firstResult = await this.getUlog(starttime, endtime, 0, 500);

    if (!firstResult || !firstResult.data) {
      log.error('[SCP] 获取ulog失败');
      return null;
    }

    const total = firstResult.count || 0;
    log.info(`[SCP] 总共有 ${total} 条ulog数据`);

    let allData = firstResult.data || [];

    if (total > 500) {
      const pages = Math.ceil(total / 500);
      for (let page = 1; page < pages; page++) {
        const start = page * 500;
        log.info(`[SCP] 获取第 ${page + 1} 页数据`);

        const pageResult = await this.getUlog(starttime, endtime, start, 500);
        if (pageResult && pageResult.data) {
          allData = allData.concat(pageResult.data);
        }
      }
    }

    return {
      data: {
        data: allData,
        total: total
      }
    };
  }

  async getAlert(starttime, endtime) {
    await this.ensureLogin();

    // SCP告警API使用日期字符串格式，不是时间戳
    // 转换格式: YYYY-MM-DD -> YYYY-MM-DD HH:MM:SS
    let beginTime = starttime;
    let endTime = endtime;

    // 如果是日期格式（YYYY-MM-DD），添加时间
    if (beginTime && /^\d{4}-\d{2}-\d{2}$/.test(beginTime)) {
      beginTime = `${beginTime} 00:00:00`;
    }
    if (endTime && /^\d{4}-\d{2}-\d{2}$/.test(endTime)) {
      endTime = `${endTime} 23:59:59`;
    }

    // SCP告警API路径: /admin/alarm/logs/history/aggregation
    const params = new URLSearchParams({
      start: 0,
      limit: 200,
      groups: 'host,net,platform,storage,vm,container,aicp',
      begin_time: beginTime,
      end_time: endTime
    });

    const url = `${this.baseUrl}/admin/alarm/logs/history/aggregation?${params.toString()}`;
    log.info(`[SCP] 请求告警 URL: ${url}`);

    const result = await sendRequest(url, {
      method: 'GET',
      headers: {
        ...this.session.tokenHeader,
        'Content-Type': 'application/json'
      }
    }, null, this.session.cookies, 'SCP获取告警');

    return result;
  }
}

// ==================== 巡检主逻辑 ====================

/**
 * 执行HCI环境巡检
 */
async function inspectHciEnv(ip, user, password, startTime, endTime) {
  const stats = {
    total_ulog: 0,
    success_ulog: 0,
    fail_ulog: 0,
    timeout_ulog: 0,
    total_alert: 0,
    login_failed: false,
    login_error: null,
    // ulog/alert 获取失败（非认证错误，如 socket hang up / 请求超时 / 网络异常）
    // 区别于"无数据"：fetch_failed 表示 API 调不通，结果不可信
    ulog_fetch_error: null,
    alert_fetch_error: null,
    deduplicated_ulog: [],
    deduplicated_alert: [],
    hci_version_info: null,
    app_cores: [],
    kernel_cores: [],
    // core 文件 SSH 扫描失败信息（节点不可达等），非空表示结果可能不完整
    core_error: null,
    banners: [],
    banner_ignored: 0
  };

  try {
    const api = new HciApi(ip, user, password);

    // 获取HCI版本信息（通过SSH）
    try {
      stats.hci_version_info = await getHciVersionInfo(ip, password);
      log.info(`[HCI] 版本信息获取成功: ${stats.hci_version_info.substring(0, 100)}...`);
    } catch (e) {
      log.warn(`[HCI] 版本信息获取失败: ${e.message}`);
      stats.hci_version_info = `获取失败: ${e.message}`;
    }

    // 获取Core文件列表
    try {
      const coreResult = await getCoreFiles(ip, password);
      if (coreResult) {
        stats.app_cores = coreResult.app_cores || [];
        stats.kernel_cores = coreResult.kernel_cores || [];
        stats.core_error = coreResult.error || null;
        log.info(`[HCI] Core文件: app_cores=${stats.app_cores.length}, kernel_cores=${stats.kernel_cores.length}${stats.core_error ? '（扫描异常: ' + stats.core_error + '）' : ''}`);
      }
    } catch (e) {
      log.warn(`[HCI] Core文件获取失败: ${e.message}`);
      stats.core_error = e.message;
    }

    // 获取ulog
    try {
      const ulogResult = await api.getAllUlog(startTime, endTime);
      if (ulogResult && ulogResult.data && ulogResult.data.data) {
        const logs = ulogResult.data.data;
        stats.total_ulog = logs.length;

        // 统计status分布
        const statusDist = {};
        for (const log of logs) {
          const s = log.status;
          statusDist[s] = (statusDist[s] || 0) + 1;
        }
        log.info(`[HCI] status分布: ${JSON.stringify(statusDist)}`);

        for (const log of logs) {
          let status = log.status;
          // 处理字符串格式的status
          const statusStr = String(status).toLowerCase();

          // status: 1=进行中, 2=完成, 3=失败, 4=超时, 100=成功, -1=失败
          if (status === 100 || status === 2 || statusStr === '完成' || statusStr === 'finish' || statusStr === 'success') {
            stats.success_ulog++;
          } else if (status === -1 || status === 3 || statusStr === '失败' || statusStr === 'failure' || statusStr === 'fail' || statusStr === 'error') {
            stats.fail_ulog++;
          } else if (status === 4) {
            stats.timeout_ulog++;
          }
        }

        // 处理超时日志（执行时间超过2小时）
        for (const log of logs) {
          if (log.start && log.end) {
            const startTs = typeof log.start === 'number' ? log.start : parseInt(log.start);
            const endTs = typeof log.end === 'number' ? log.end : parseInt(log.end);
            const executionSeconds = endTs - startTs;
            if (executionSeconds > 7200) {
              stats.timeout_ulog++;
            }
          }
        }

        // 去重处理，传入版本信息
        stats.deduplicated_ulog = logProcessor.processHciUlog(logs, 7200, stats.hci_version_info, { user: 'root', password, port: 22 });
        log.info(`[HCI] ulog统计: 总数=${stats.total_ulog}, 成功=${stats.success_ulog}, 失败=${stats.fail_ulog}, 超时=${stats.timeout_ulog}, 去重后=${stats.deduplicated_ulog.length}`);
      }
    } catch (e) {
      log.error(`[HCI] 获取ulog失败: ${e.message}`);
      // 检测认证失败
      if (isAuthError(e)) {
        stats.login_failed = true;
        stats.login_error = e.message;
      } else {
        // 非认证错误（socket hang up / 请求超时 / 网络异常等）记录下来，避免被误报为"无数据"
        stats.ulog_fetch_error = e.message;
      }
    }

    // 获取告警
    try {
      const alertResult = await api.getAlert(startTime, endTime);
      if (alertResult && alertResult.data && alertResult.data.data) {
        const alerts = alertResult.data.data;
        stats.total_alert = alerts.length;

        // 去重处理，传入版本信息
        stats.deduplicated_alert = logProcessor.processHciAlert(alerts, stats.hci_version_info, { user: 'root', password, port: 22 });
        log.info(`[HCI] 告警数: ${stats.total_alert}, 去重后=${stats.deduplicated_alert.length}`);
      }
    } catch (e) {
      log.error(`[HCI] 获取告警失败: ${e.message}`);
      // 检测认证失败（如果之前未标记）
      if (isAuthError(e)) {
        if (!stats.login_failed) {
          stats.login_failed = true;
          stats.login_error = e.message;
        }
      } else {
        stats.alert_fetch_error = e.message;
      }
    }

    // 获取横幅告警
    try {
      const bannerResult = await api.getBanner();
      if (bannerResult && bannerResult.data && bannerResult.data.register_banners) {
        const banners = bannerResult.data.register_banners;
        stats.banners = banners;

        // 加载忽略规则
        const yaml = require('js-yaml');
        const fs = require('fs');
        const path = require('path');
        const ignoreConfigPath = path.join(__dirname, '../../config/banner_ignore.yaml');
        let ignoredTitles = [];

        try {
          if (fs.existsSync(ignoreConfigPath)) {
            const ignoreConfig = yaml.load(fs.readFileSync(ignoreConfigPath, 'utf8'));
            ignoredTitles = ignoreConfig?.ignored_titles || [];
          }
        } catch (err) {
          log.warn(`[HCI] 加载banner忽略规则失败: ${err.message}`);
        }

        let ignoredCount = 0;
        banners.forEach(banner => {
          if (ignoredTitles.includes(banner.title)) {
            banner.isIgnored = true;
            banner.ignoreReason = '非bug，未更新规则库';
            ignoredCount++;
          } else {
            banner.isIgnored = false;
          }
        });
        stats.banner_ignored = ignoredCount;
        log.info(`[HCI] 横幅告警: 总数=${banners.length}, 忽略=${ignoredCount}`);
      }
    } catch (e) {
      log.warn(`[HCI] 获取横幅告警失败: ${e.message}`);
    }

  } catch (e) {
    log.error(`[HCI] 巡检失败: ${e.message}`);
    // 认证失败或登录相关错误
    if (isAuthError(e)) {
      stats.login_failed = true;
      stats.login_error = e.message;
    }
  }

  return stats;
}

/**
 * 执行SCP环境巡检
 */
async function inspectScpEnv(ip, user, password, startTime, endTime) {
  const stats = {
    total_ulog: 0,
    success_ulog: 0,
    fail_ulog: 0,
    timeout_ulog: 0,
    total_alert: 0,
    login_failed: false,
    login_error: null,
    ulog_fetch_error: null,
    alert_fetch_error: null,
    deduplicated_ulog: [],
    deduplicated_alert: [],
    scp_version_info: null,
    app_cores: [],
    kernel_cores: [],
    // core 文件 SSH 扫描失败信息，非空表示结果可能不完整
    core_error: null
  };

  try {
    const api = new ScpApi(ip, user, password);

    // 获取SCP版本信息（通过SSH，先探测→失败开端口→重试；仍失败则降级为登记版本）
    try {
      stats.scp_version_info = await getScpVersionInfo(ip, password);
      // SSH 失败时 getScpVersionInfo 返回 "获取失败:..." 字符串，降级为登记版本
      if (typeof stats.scp_version_info === 'string' && stats.scp_version_info.startsWith('获取失败:')) {
        let degradedVersion = '';
        try {
          const cluster = await hardwareDb.getClusterInfo(ip);
          const rawVersion = cluster?.version;
          if (rawVersion) {
            degradedVersion = `${rawVersion}（SSH未连接，登记版本）`;
          }
        } catch (dbErr) {
          log.warn(`[SCP] 登记版本查询失败: ${dbErr.message}`);
        }
        stats.scp_version_info = degradedVersion || '无法连接环境获取SCP版本信息';
        log.warn(`[SCP] 版本信息降级: ${stats.scp_version_info}`);
      } else {
        log.info(`[SCP] 版本信息获取成功: ${stats.scp_version_info.substring(0, 100)}...`);
      }
    } catch (e) {
      log.warn(`[SCP] 版本信息获取失败: ${e.message}`);
      stats.scp_version_info = `获取失败: ${e.message}`;
    }

    // 获取Core文件列表 (SCP使用sysadm用户和22345端口)
    try {
      const coreResult = await getCoreFilesScp(ip, password);
      if (coreResult) {
        stats.app_cores = coreResult.app_cores || [];
        stats.kernel_cores = coreResult.kernel_cores || [];
        stats.core_error = coreResult.error || null;
        log.info(`[SCP] Core文件: app_cores=${stats.app_cores.length}, kernel_cores=${stats.kernel_cores.length}${stats.core_error ? '（扫描异常: ' + stats.core_error + '）' : ''}`);
      }
    } catch (e) {
      log.warn(`[SCP] Core文件获取失败: ${e.message}`);
      stats.core_error = e.message;
    }

    // 获取ulog
    try {
      const ulogResult = await api.getAllUlog(startTime, endTime);
      if (ulogResult && ulogResult.data && ulogResult.data.data) {
        const logs = ulogResult.data.data;
        stats.total_ulog = logs.length;

        for (const log of logs) {
          const state = log.state;
          if (state === 'finish') {
            stats.success_ulog++;
          } else if (state === 'failure') {
            stats.fail_ulog++;
          }
        }

        // 处理超时日志（执行时间超过2小时）
        for (const log of logs) {
          if (log.begin_time && log.end_time) {
            const startTs = new Date(log.begin_time).getTime() / 1000;
            const endTs = new Date(log.end_time).getTime() / 1000;
            const executionSeconds = endTs - startTs;
            if (executionSeconds > 7200) {
              stats.timeout_ulog++;
            }
          }
        }

        // 去重处理，传入版本信息
        stats.deduplicated_ulog = await logProcessor.processScpUlog(logs, 7200, stats.scp_version_info, { user: 'root', password, port: 22 }, ip);
        log.info(`[SCP] ulog统计: 总数=${stats.total_ulog}, 成功=${stats.success_ulog}, 失败=${stats.fail_ulog}, 超时=${stats.timeout_ulog}, 去重后=${stats.deduplicated_ulog.length}`);
      }
    } catch (e) {
      log.error(`[SCP] 获取ulog失败: ${e.message}`);
      // 检测认证失败
      if (isAuthError(e)) {
        stats.login_failed = true;
        stats.login_error = e.message;
      } else {
        stats.ulog_fetch_error = e.message;
      }
    }

    // 获取告警
    try {
      const alertResult = await api.getAlert(startTime, endTime);
      // SCP告警API返回格式: {data: [...], count: ...}
      if (alertResult && alertResult.data) {
        const alerts = alertResult.data;
        stats.total_alert = alerts.length;

        // 去重处理，传入版本信息
        stats.deduplicated_alert = await logProcessor.processScpAlert(alerts, stats.scp_version_info, { user: 'root', password, port: 22 }, ip);
        log.info(`[SCP] 告警数: ${stats.total_alert}, 去重后=${stats.deduplicated_alert.length}`);
      }
    } catch (e) {
      log.error(`[SCP] 获取告警失败: ${e.message}`);
      // 检测认证失败（如果之前未标记）
      if (isAuthError(e)) {
        if (!stats.login_failed) {
          stats.login_failed = true;
          stats.login_error = e.message;
        }
      } else {
        stats.alert_fetch_error = e.message;
      }
    }

  } catch (e) {
    log.error(`[SCP] 巡检失败: ${e.message}`);
    // 认证失败或登录相关错误
    if (isAuthError(e)) {
      stats.login_failed = true;
      stats.login_error = e.message;
    }
  }

  return stats;
}

/**
 * 执行巡检（统一入口）
 */
async function runInspection(envType, ip, user, password, startTime, endTime) {
  const type = (envType || 'hci').toLowerCase();

  if (type === 'scp') {
    return inspectScpEnv(ip, user, password, startTime, endTime);
  } else {
    return inspectHciEnv(ip, user, password, startTime, endTime);
  }
}

// ==================== 脚本巡检项执行 ====================

const { spawn } = require('child_process');
const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

/**
 * 执行外部脚本巡检项
 * @param {object} options - 执行参数
 * @param {string} options.scriptPath - 脚本路径
 * @param {string} options.scriptParams - 参数模板，支持变量替换
 * @param {string} options.envIp - 环境IP
 * @param {string} options.password - 密码
 * @param {string} options.startDate - 开始日期
 * @param {string} options.endDate - 结束日期
 * @returns {Promise<object>} 巡检结果
 */
async function runScriptInspection(options) {
  const { scriptPath, scriptParams, envIp, password, startDate, endDate } = options;

  log.info(`[脚本巡检] 开始执行: ${scriptPath}`);

  // 替换参数模板中的变量
  let finalParams = scriptParams || '';
  finalParams = finalParams.replace(/\{env_ip\}/g, envIp);
  finalParams = finalParams.replace(/\{password\}/g, password);
  finalParams = finalParams.replace(/\{start_date\}/g, startDate);
  finalParams = finalParams.replace(/\{end_date\}/g, endDate);

  // 构建命令
  const command = finalParams ? `${scriptPath} ${finalParams}` : scriptPath;
  log.info(`[脚本巡检] 执行命令: ${command.replace(password, '******')}`);

  return new Promise((resolve, reject) => {
    const startTime = Date.now();

    exec(command, { timeout: 300000, maxBuffer: 10 * 1024 * 1024 }, async (error, stdout, stderr) => {
      const duration = Date.now() - startTime;

      if (error) {
        log.error(`[脚本巡检] 执行失败: ${error.message}`);
        resolve({
          success: false,
          code: 'script_error',
          count: 0,
          summary: `脚本执行失败: ${error.message}`,
          details: [],
          error: error.message,
          duration
        });
        return;
      }

      // 解析 stdout（期望 JSON 格式）
      try {
        const output = stdout.trim();
        log.info(`[脚本巡检] 输出长度: ${output.length}`);

        // 尝试解析 JSON
        let result;
        try {
          result = JSON.parse(output);
        } catch (parseErr) {
          // 如果不是 JSON，当作纯文本结果处理
          result = {
            code: 'script_output',
            count: 0,
            summary: output.substring(0, 200),
            details: output
          };
        }

        resolve({
          success: true,
          ...result,
          duration
        });
      } catch (err) {
        log.error(`[脚本巡检] 解析输出失败: ${err.message}`);
        resolve({
          success: false,
          code: 'parse_error',
          count: 0,
          summary: `解析脚本输出失败: ${err.message}`,
          details: [],
          error: err.message,
          duration
        });
      }
    });
  });
}

module.exports = {
  // 巡检函数
  runInspection,

  // 脚本巡检函数
  runScriptInspection,

  // Core 文件扫描（供测试与复用）
  getCoreFiles,
  getCoreFilesScp,

  // 版本信息获取（复用操作日志 SSH 链路，供泄露/操作日志提交 issue 使用）
  getHciVersionInfo,
  getScpVersionInfo
};