/**
 * HCI API Client
 * 基于 inspection_service.js 的 HciSession 封装，提供 get/post 方法供存储和 GC 模块使用
 */

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');
const logger = require('../../utils/logger');
const log = logger.createLogger('hci');
const { classifyNetworkError, formatErrorWithCode } = require('../../utils/error_codes');

/**
 * RSA 加密（与 inspection_service.js 一致）
 */
function rsaEncrypt(plainText, pubKeyHex) {
    const modulus = Buffer.from(pubKeyHex, 'hex');
    const exponent = 65537;

    function intToBuffer(num) {
        const bytes = [];
        while (num > 0) { bytes.unshift(num & 0xff); num >>= 8; }
        return Buffer.from(bytes);
    }
    function derEncodeInteger(buf) {
        if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0x00]), buf]);
        return Buffer.concat([Buffer.from([0x02]), derLen(buf.length), buf]);
    }
    function derLen(len) {
        if (len < 128) return Buffer.from([len]);
        const bytes = [];
        let t = len;
        while (t > 0) { bytes.unshift(t & 0xff); t >>= 8; }
        return Buffer.concat([Buffer.from([0x80 | bytes.length]), Buffer.from(bytes)]);
    }

    const derMod = derEncodeInteger(modulus);
    const derExp = derEncodeInteger(intToBuffer(exponent));
    const seq = Buffer.concat([Buffer.from([0x30]), derLen(derMod.length + derExp.length), derMod, derExp]);
    const pemKey = `-----BEGIN RSA PUBLIC KEY-----\n${seq.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END RSA PUBLIC KEY-----`;

    const encrypted = crypto.publicEncrypt({ key: pemKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(plainText, 'utf8'));
    return encrypted.toString('hex');
}

/**
 * 发送 HTTPS 请求（简化版，与 inspection_service.js 保持一致）
 */
function sendRequest(urlStr, options = {}, data = null, cookieJar = null) {
    return new Promise((resolve, reject) => {
        const url = new URL(urlStr);
        const protocol = url.protocol === 'https:' ? https : http;

        const headers = { ...(options.headers || {}) };
        if (cookieJar && Object.keys(cookieJar).length > 0) {
            headers['Cookie'] = Object.entries(cookieJar).map(([k, v]) => `${k}=${v}`).join('; ');
        }

        let postData = null;
        if (data && options.method !== 'GET') {
            postData = typeof data === 'object' ? JSON.stringify(data) : data;
            headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded';
            headers['Content-Length'] = Buffer.byteLength(postData);
        }

        const req = protocol.request({
            hostname: url.hostname,
            port: url.port || (url.protocol === 'https:' ? 443 : 80),
            path: url.pathname + url.search,
            method: options.method || 'GET',
            headers,
            rejectUnauthorized: false
        }, (res) => {
            if (cookieJar !== null) {
                const setCookie = res.headers['set-cookie'];
                if (setCookie) {
                    setCookie.forEach(c => {
                        const m = c.match(/^([^=]+)=([^;]+)/);
                        if (m) cookieJar[m[1]] = m[2];
                    });
                }
            }

            let stream = res;
            if (res.headers['content-encoding'] === 'gzip') stream = res.pipe(zlib.createGunzip());
            else if (res.headers['content-encoding'] === 'deflate') stream = res.pipe(zlib.createInflate());

            const chunks = [];
            stream.on('data', c => chunks.push(c));
            stream.on('end', () => {
                const body = Buffer.concat(chunks).toString('utf8');
                try { resolve(body ? JSON.parse(body) : {}); }
                catch { resolve({ raw: body }); }
            });
        });

        req.on('error', (err) => {
            const classified = classifyNetworkError(err);
            reject(classified ? new Error(formatErrorWithCode(err, 'HCI')) : err);
        });
        req.setTimeout(10000, () => {
            req.destroy();
            reject(new Error(formatErrorWithCode(new Error('请求超时'), 'HCI')));
        });
        if (postData) req.write(postData);
        req.end();
    });
}

/**
 * HCI Session — 登录后自动携带 Cookie + CSRF Token
 * 内置会话池：同集群 IP + 用户复用同一实例，减少重复登录
 */
class HciSession {
    // 会话池：key = "ip:user"，value = { session, lastActive }
    static _pool = new Map();
    static SESSION_TTL_MS = 30 * 60 * 1000; // 30 分钟无活动则过期

    /**
     * 获取（或创建）缓存的会话实例
     * @param {string} ip
     * @param {string} user
     * @param {string} password
     * @returns {HciSession}
     */
    static getSession(ip, user, password) {
        const key = `${ip}:${user}`;
        const entry = HciSession._pool.get(key);
        if (entry && Date.now() - entry.lastActive < HciSession.SESSION_TTL_MS && entry.session.loggedIn) {
            entry.lastActive = Date.now();
            return entry.session;
        }
        // 过期或不存在，创建新实例
        const session = new HciSession(ip, user, password);
        HciSession._pool.set(key, { session, lastActive: Date.now() });
        return session;
    }

    /**
     * 清除指定集群的会话缓存（密码变更、主动下线时调用）
     * @param {string} ip
     * @param {string} [user]
     */
    static invalidate(ip, user) {
        if (user) {
            HciSession._pool.delete(`${ip}:${user}`);
        } else {
            for (const key of HciSession._pool.keys()) {
                if (key.startsWith(`${ip}:`)) HciSession._pool.delete(key);
            }
        }
    }

    /**
     * @param {string} ip - 集群管理 IP
     * @param {string} user - 登录用户
     * @param {string} password - 登录密码
     */
    constructor(ip, user, password) {
        this.ip = ip;
        this.user = user;
        this.password = password;
        this.cookies = {};
        this.csrfToken = '';
        this.loggedIn = false;
        // 已知「与票据无关、恒定返回认证失败」的端点（如某些 HCI 版本
        // recyclebin/vms 子接口返回 401「主控是否在线」）：命中后不再触发重登，
        // 由调用方走兜底逻辑，避免每次轮询都白白重登一次。
        this._noAuthRetryPaths = new Set();
    }

    /**
     * 标记某端点无需按会话过期的逻辑重登（该端点自身不可用）。
     * @param {string} path
     */
    markNoAuthRetry(path) {
        if (path) this._noAuthRetryPaths.add(path);
    }

    _matchNoAuthRetry(url) {
        for (const p of this._noAuthRetryPaths) {
            if (url.includes(p)) return true;
        }
        return false;
    }

    /**
     * 登录并保存会话（已登录则跳过）
     */
    async login() {
        if (this.loggedIn) return;

        const baseUrl = `https://${this.ip}`;
        const loginPageUrl = `${baseUrl}/login`;
        const secretUrl = `${baseUrl}/vapi/json/access/secret`;
        const ticketUrl = `${baseUrl}/vapi/extjs/access/ticket`;

        // 获取登录页 RSA 公钥
        const html = await this._fetchPage(loginPageUrl);
        const rsaMatch = html.match(/RSAModulus\s*:\s*"([^"]+)"/);
        if (!rsaMatch) throw new Error('获取RSA公钥失败');
        const pubRsaKey = rsaMatch[1];

        // 获取 secret
        const secretResult = await sendRequest(secretUrl, { method: 'GET' }, null, this.cookies);
        const secret = secretResult?.data?.secret || '';

        // 加密密码并登录
        const encryptedPassword = rsaEncrypt(this.password, pubRsaKey);
        const loginData = `username=${this.user}&password=${encryptedPassword}&secret=${secret}&hardware=&certinfo=`;

        const loginResult = await sendRequest(ticketUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
        }, loginData, this.cookies);

        if (loginResult.success !== 1) {
            // 登录失败，从池中移除
            HciSession._pool.delete(`${this.ip}:${this.user}`);
            throw new Error(`登录失败: ${JSON.stringify(loginResult)}`);
        }

        this.csrfToken = loginResult.data?.CSRFPreventionToken || '';
        this.loggedIn = true;

        // 更新池中 lastActive
        const entry = HciSession._pool.get(`${this.ip}:${this.user}`);
        if (entry) entry.lastActive = Date.now();

        log.info(`[HCI] 登录成功: ${this.ip}`);
    }

    async _fetchPage(url) {
        return new Promise((resolve, reject) => {
            const req = https.get(url, { rejectUnauthorized: false }, (res) => {
                const setCookie = res.headers['set-cookie'];
                if (setCookie) {
                    setCookie.forEach(c => {
                        const m = c.match(/^([^=]+)=([^;]+)/);
                        if (m) this.cookies[m[1]] = m[2];
                    });
                }
                let body = '';
                res.on('data', chunk => body += chunk);
                res.on('end', () => resolve(body));
            });
            req.on('error', reject);
            req.setTimeout(5000, () => {
                req.destroy(new Error('HCI _fetchPage 请求超时(5s)'));
                reject(new Error(`HCI _fetchPage 请求超时(5s): ${url}`));
            });
        });
    }

    _headers() {
        const cookieStr = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join('; ');
        return {
            'Accept-Language': 'zh_CN',
            'CSRFPreventionToken': this.csrfToken,
            'Cookie': cookieStr
        };
    }

    /**
     * GET 请求（会话过期自动重登一次）
     * @param {string} url
     * @returns {Promise<object>}
     */
    async get(url) {
        const result = await sendRequest(url, { method: 'GET', headers: this._headers() }, null, this.cookies);
        // 已标记「恒定认证失败」的端点：不按会话过期处理（不重登、不误报会话过期日志）
        if (this._matchNoAuthRetry(url)) return result;
        if (this._isAuthExpired(result)) {
            this.loggedIn = false;
            await this.login();
            return sendRequest(url, { method: 'GET', headers: this._headers() }, null, this.cookies);
        }
        return result;
    }

    /**
     * POST 请求（会话过期自动重登一次）
     * @param {string} url
     * @param {string|URLSearchParams} body
     * @returns {Promise<object>}
     */
    async post(url, body) {
        const dataStr = body instanceof URLSearchParams ? body.toString() : body;
        const result = await sendRequest(url, {
            method: 'POST',
            headers: { ...this._headers(), 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(dataStr) }
        }, dataStr, this.cookies);
        if (this._isAuthExpired(result)) {
            this.loggedIn = false;
            await this.login();
            return sendRequest(url, {
                method: 'POST',
                headers: { ...this._headers(), 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(dataStr) }
            }, dataStr, this.cookies);
        }
        return result;
    }

    /**
     * 判断响应是否表示会话过期（需要重新登录）
     */
    _isAuthExpired(result) {
        if (!this.loggedIn) return false;
        if (!result) return false;
        // HTTP 401 明确表示未认证
        if (result.status === 401) {
            log.warn(`[HCI] 会话过期(401) ${this.ip}: ${result.message || result.msg || ''}`);
            return true;
        }
        // HCI 返回 success=0 且包含认证相关错误（中英文均需识别：
        // 服务端票据失效时返回「授权失败，请检查主控是否在线！」，为中文，不含英文关键词）
        if (result.success === 0) {
            const msg = (result.message || result.msg || '').toLowerCase();
            if (msg.includes('permission') || msg.includes('auth') || msg.includes('login') || msg.includes('ticket') || msg.includes('csrf') || msg.includes('token')) {
                log.warn(`[HCI] 会话过期 ${this.ip}: ${result.message || result.msg}`);
                return true;
            }
            const rawMsg = result.message || result.msg || '';
            if (rawMsg.includes('授权失败') || rawMsg.includes('主控是否在线')) {
                log.warn(`[HCI] 会话过期 ${this.ip}: ${rawMsg}`);
                return true;
            }
        }
        // HTTP 层面的重定向到登录页
        if (result.raw && result.raw.includes('/login')) {
            log.warn(`[HCI] 会话过期(重定向到登录页) ${this.ip}`);
            return true;
        }
        return false;
    }
}

/**
 * 探测 HCI 前台是否处于涉密模式（sm_mode）
 * 登录页内联 script 中 sm_mode:"1" 表示涉密环境，前台用户为 sysadmin；
 * 普通 HCI 的 front_user 为 admin。用于选择正确的前台登录账号。
 * 结果按 clusterIp 进程内缓存，避免定时任务每轮重复探测。
 * @param {string} clusterIp - 集群管理 IP
 * @returns {Promise<boolean>} true 表示涉密
 */
const _secModeCache = new Map();
const SEC_MODE_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时

function detectHciSec(clusterIp) {
    const cached = _secModeCache.get(clusterIp);
    if (cached && Date.now() - cached.at < SEC_MODE_CACHE_TTL_MS) {
        return Promise.resolve(cached.isSec);
    }
    return new Promise((resolve) => {
        const ua = { 'User-Agent': 'dfx-ops-console-detect/1.0' };
        const doRequest = (url, remainingRedirects) => {
            const req = https.get(url, { rejectUnauthorized: false, timeout: 5000, headers: ua }, (res) => {
                // 跟随一次重定向（HCI 前台常从 / 跳到 /login）
                if ((res.statusCode === 301 || res.statusCode === 302) && res.headers.location && remainingRedirects > 0) {
                    res.resume();
                    const next = res.headers.location.startsWith('http')
                        ? res.headers.location
                        : new URL(res.headers.location, url).href;
                    return doRequest(next, remainingRedirects - 1);
                }
                let body = '';
                res.on('data', (chunk) => { body += chunk; });
                res.on('end', () => {
                    const m = body.match(/sm_mode\s*[:=]\s*["']?(\d+)["']?/);
                    const isSec = m ? m[1] === '1' : false;
                    _secModeCache.set(clusterIp, { isSec, at: Date.now() });
                    resolve(isSec);
                });
                res.on('error', () => resolve(false));
            });
            req.on('error', () => resolve(false));
            req.on('timeout', () => { req.destroy(); resolve(false); });
        };
        doRequest(`https://${clusterIp}/`, 3);
    });
}

/**
 * 选择正确的前台登录用户：涉密环境用 sysadmin，普通环境用配置的 front_user
 * @param {string} clusterIp
 * @param {string} configuredFrontUser
 * @returns {Promise<string>}
 */
async function resolveFrontUser(clusterIp, configuredFrontUser) {
    const isSec = await detectHciSec(clusterIp);
    return isSec ? 'sysadmin' : (configuredFrontUser || 'admin');
}

/**
 * 检查集群是否正在升级
 * 需要先登录 HCI，再调用 internal-api，data.status 非空表示升级中
 * @param {string} clusterIp - 集群管理 IP
 * @param {string} password - 前台登录密码
 * @param {string} [user='admin'] - 前台登录用户名
 * @returns {Promise<{upgrading: boolean, status: string}>} upgrading=true 表示升级中
 */
async function isClusterUpgrading(clusterIp, password, user = 'admin') {
    if (!clusterIp) return { upgrading: false, status: '' };

    try {
        const session = HciSession.getSession(clusterIp, user, password);
        await session.login();

        const result = await session.get(
            `https://${clusterIp}/hci/vt/internal-api/v1/updateservice/details`
        );

        const status = result?.data?.status ?? '';
        const upgrading = status !== '';
        return { upgrading, status };
    } catch (err) {
        log.warn(`[HCI] 检查升级状态失败 ${clusterIp}: ${err.message}`);
        // 请求失败时保守处理：不跳过恢复
        return { upgrading: false, status: '' };
    }
}

module.exports = { HciSession, isClusterUpgrading, detectHciSec, resolveFrontUser };