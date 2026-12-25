/**
 * IDTrust OAuth2.0 认证模块
 * 用于对接深信服统一身份安全管理平台 (IDTrust)
 */

const express = require('express');
const router = express.Router();
const platformSession = require('./platform-session');
const https = require('https');
const http = require('http');
const querystring = require('querystring');
const url = require('url');

// 配置模块
const config = require('../../../config');

// 日志模块
const logger = require('../../utils/logger');
const log = logger.createLogger('auth');

// Cookie 配置
const USER_INFO_COOKIE = 'idtrust_user_test_sso';
const COOKIE_PATH = process.env.OPS_PUBLIC_BASE_PATH || '/';
const PUBLIC_BASE_PATH = process.env.OPS_PUBLIC_BASE_PATH || '';
const COOKIE_MAX_AGE = 24 * 60 * 60 * 1000; // 24小时

/**
 * 发送 HTTP 请求到 IDTrust 服务器
 * @param {string} serverUrl - 服务器地址
 * @param {string} path - 请求路径
 * @param {string} method - 请求方法
 * @param {object} params - 请求参数
 * @param {boolean} isFormData - 是否为 form 数据
 * @returns {Promise<object>} 响应 JSON
 */
function requestIdtrust(serverUrl, path, method, params, isFormData = false) {
    return new Promise((resolve, reject) => {
        const parsedUrl = new URL(path, serverUrl);
        const isHttps = parsedUrl.protocol === 'https:';
        const httpModule = isHttps ? https : http;

        const options = {
            hostname: parsedUrl.hostname,
            port: parsedUrl.port || (isHttps ? 443 : 80),
            path: parsedUrl.pathname + parsedUrl.search,
            method: method,
            headers: isFormData ? {
                'Content-Type': 'application/x-www-form-urlencoded'
            } : {
                'Content-Type': 'application/json'
            },
            timeout: 30000
        };

        const req = httpModule.request(options, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => {
                try {
                    const json = JSON.parse(data);
                    resolve(json);
                } catch (e) {
                    resolve(data); // 返回原始数据
                }
            });
        });

        req.on('error', reject);
        req.on('timeout', () => reject(new Error('请求超时')));

        if (params) {
            const body = isFormData ? querystring.stringify(params) : JSON.stringify(params);
            req.write(body);
        }
        req.end();
    });
}

/**
 * 获取 IDTrust 配置
 */
function getIdtrustConfig() {
    return (config.loadIdtrustConfig().idtrust || config.loadIdtrustConfig());
}

/**
 * 用授权码换取 Token
 * @param {string} code - 授权码
 * @param {string} redirectUri - 回调地址（需与授权时一致）
 * @returns {Promise<object>} token 信息
 */
async function exchangeCodeForToken(code, redirectUri) {
    const cfg = getIdtrustConfig();

    const params = {
        grant_type: 'authorization_code',
        code: code,
        client_id: cfg.client_id,
        client_secret: cfg.client_secret,
        redirect_uri: redirectUri
    };

    log.info(`[Auth] 换取 access_token, redirect_uri: ${redirectUri}`);
    const result = await requestIdtrust(cfg.server_url, '/oauth2/token', 'POST', params, true);
    return result;
}

/**
 * 用 Token 获取用户信息
 * @param {string} accessToken - access_token
 * @returns {Promise<object>} 用户信息
 */
async function getUserInfo(accessToken) {
    const cfg = getIdtrustConfig();
    log.info('[Auth] 获取用户信息');

    // 使用 GET 方式，access_token 作为 URL 参数
    const result = await requestIdtrust(cfg.server_url, `/oauth2/get_user_info?access_token=${encodeURIComponent(accessToken)}`, 'GET', null, false);

    if (result.errcode) {
        throw new Error(result.errmsg || '获取用户信息失败');
    }
    return result;
}

/**
 * 检查 IDTrust 登录是否启用
 */
function isEnabled() {
    return config.isIdtrustEnabled();
}

/**
 * 检查当前请求是否在 IDTrust bypass IP 白名单中
 */
function isIdtrustBypassed(req) {
    const host = req.get('host');
    const bypassIps = getIdtrustConfig().bypass_ips || [];
    // localhost / 127.0.0.1 自动 bypass（调试环境需要）
    if (host === 'localhost' || host.startsWith('localhost:') || host === '127.0.0.1' || host.startsWith('127.0.0.1:')) {
        return true;
    }
    return bypassIps.some(ip => host === ip || host === `${ip}:8099` || host === `${ip}:80`);
}

/**
 * 验证 cookie 中的用户信息是否有效
 * @param {object} userInfo - 用户信息对象
 * @returns {{valid: boolean, error?: string}} 验证结果
 */
function validateUserInfo(userInfo) {
    if (!userInfo || typeof userInfo !== 'object') {
        return { valid: false, error: '用户信息为空或不是对象' };
    }

    // 检查必需字段
    if (!userInfo.username || typeof userInfo.username !== 'string') {
        return { valid: false, error: 'username 字段缺失或无效' };
    }

    if (!userInfo.userid && !userInfo.name) {
        return { valid: false, error: 'userid 和 name 字段都缺失' };
    }

    // 检查 userid 格式：历史工号是纯数字，但 IDTrust 现在返回字母开头的账号（如 w80794），
    // 原纯数字校验会把刚写入的合法 cookie 判成脏数据，导致 userinfo 返回 authRequired、
    // 前端重新跳 SSO，形成"一直刷新"的死循环。这里只挡空格/控制字符/超长。
    const userid = userInfo.userid || userInfo.name;
    if (userid && !/^[A-Za-z0-9_.-]{1,64}$/.test(String(userid))) {
        return { valid: false, error: `userid 格式异常: ${userid}` };
    }

    // 检查 username 不应该包含纯数字（工号）
    if (/^\d+$/.test(userInfo.username)) {
        return { valid: false, error: `username 是纯数字（工号）: ${userInfo.username}` };
    }

    // 检查 username 和 userid 是否被错误拼接
    const username = userInfo.username;
    const idStr = String(userid);
    if (username.endsWith(idStr) && username.length > idStr.length) {
        const prefix = username.slice(0, -idStr.length);
        if (prefix.length >= 2) {
            return { valid: false, error: `username 疑似拼接了 userid: ${username}` };
        }
    }

    // 检查 group 字段（应该是以 / 开头的路径）
    if (userInfo.group && typeof userInfo.group === 'string') {
        if (!userInfo.group.startsWith('/')) {
            return { valid: false, error: `group 格式异常（应以/开头）: ${userInfo.group}` };
        }
        if (userInfo.group === '/') {
            return { valid: false, error: 'group 不能仅为 /' };
        }
    }

    return { valid: true };
}

/**
 * 获取当前登录用户信息（从 cookie）
 * @param {object} req - 请求对象
 * @returns {object|null} 用户信息或 null
 */
function getUserFromCookie(req) {
    const cookies = req.headers.cookie || '';
    const match = cookies.match(new RegExp(`${USER_INFO_COOKIE}=([^;]+)`));
    if (match) {
        try {
            // Cookie 值可能被双重 URL 编码，需要解码两次
            let cookieValue = match[1];
            cookieValue = decodeURIComponent(cookieValue);
            cookieValue = decodeURIComponent(cookieValue);
            return JSON.parse(cookieValue);
        } catch (e) {
            // 不打印 raw：cookie 里可能有密码/令牌
            log.error(`[Auth] 解析 cookie 失败: ${e.message} (len=${match[1].length})`);
            return null;
        }
    }
    return null;
}

/**
 * 设置用户信息到 cookie
 * @param {object} res - 响应对象
 * @param {object} userInfo - 用户信息
 */
function setUserCookie(res, userInfo) {
    res.cookie(USER_INFO_COOKIE, encodeURIComponent(JSON.stringify(userInfo)), {
        maxAge: COOKIE_MAX_AGE,
        httpOnly: false, // 前端需要读取
        path: COOKIE_PATH
    });
}

/**
 * 清除用户 cookie
 * @param {object} res - 响应对象
 */
function clearUserCookie(res) {
    res.cookie(USER_INFO_COOKIE, '', {
        maxAge: 0,
        path: COOKIE_PATH
    });
}

/**
 * 获取当前请求的用户信息（优先从缓存 cookie 获取，否则从 ep_jwt_token 解析）
 * @param {object} req - 请求对象
 * @returns {object|null} 用户信息或 null
 */
function getCurrentUser(req) {
    // 优先从 idtrust_user cookie 获取
    const cachedUser = getUserFromCookie(req);
    if (cachedUser) {
        return cachedUser;
    }

    // 从 ep_jwt_token 获取
    const epJwtToken = getCookieValue(req, 'ep_jwt_token');
    if (epJwtToken) {
        try {
            const userInfo = parseJwtPayload(epJwtToken);
            if (userInfo && userInfo.username) {
                // 注意：不要让 ...userInfo 覆盖前面的字段
                const { name, username: rawUsername, group: groupField, ...rest } = userInfo;
                return {
                    username: userInfo.display_name || rawUsername,
                    group: groupField || '',
                    userid: rawUsername,
                    name: rawUsername,
                    ...rest
                };
            }
        } catch (e) {
            log.warn(`[Auth] getCurrentUser 解析 ep_jwt_token 失败: ${e.message}`);
        }
    }

    return null;
}

// ==================== API 接口 ====================

/**
 * 获取当前用户信息
 * GET /api/auth/userinfo
 *
 * 1. 先检查 idtrust_user cookie
 * 2. 如果没有，检查 ep_jwt_token（SSO token）
 * 3. 如果都没有，返回 authRequired
 */
router.get('/userinfo', async (req, res) => {
    try {
        // bypass IP 白名单，直接视为已登录
        if (isIdtrustBypassed(req)) {
const mockUser = { ...getIdtrustConfig().bypass_mock_user || {}, fromCache: false };
            setUserCookie(res, mockUser);
            return res.json({ success: true, data: mockUser });
        }

        // 检查是否启用
        if (!isEnabled()) {
            return res.status(401).json({ error: 'IDTrust 登录未启用' });
        }

        // 只记 cookie 的 key：value 里可能有后台密码、hook token、GitLab token
        const cookieKeys = String(req.headers.cookie || '')
            .split(';')
            .map(c => c.split('=')[0].trim())
            .filter(Boolean);
        log.info(`[Auth] /api/auth/userinfo 收到的 cookie keys: ${cookieKeys.join(',') || '(none)'}`);

        // 先检查本地 idtrust_user cookie
        const cachedUser = getUserFromCookie(req);
        if (cachedUser) {
            // 验证 cookie 数据有效性
            const validation = validateUserInfo(cachedUser);
            if (validation.valid) {
                log.info(`[Auth] 使用 idtrust_user 缓存用户信息: ${cachedUser.username || cachedUser.user_name || 'unknown'}`);
                return res.json({ success: true, data: cachedUser, fromCache: true });
            } else {
                // Cookie 无效，清除并重新认证
                log.warn(`[Auth] Cookie 验证失败: ${validation.error}，清除并重新认证`);
                clearUserCookie(res);
                return res.json({ success: false, authRequired: true });
            }
        }

        // 尝试从 ep_jwt_token 获取用户信息
        const epJwtToken = getCookieValue(req, 'ep_jwt_token');
        if (epJwtToken) {
            try {
                const userInfo = parseJwtPayload(epJwtToken);
                if (userInfo && userInfo.username) {
                    log.info(`[Auth] 使用 ep_jwt_token 用户信息: ${JSON.stringify(userInfo)}`);
                    // 注意：不要让 ...userInfo 覆盖前面的字段
                    const { name, username: rawUsername, group: groupField, ...rest } = userInfo;
                    const normalizedUserInfo = {
                        username: userInfo.display_name || rawUsername,
                        group: groupField || '',
                        userid: rawUsername,
                        user_name: userInfo.display_name || rawUsername,
                        name: rawUsername,
                        sub_account: rawUsername,
                        desc: '',
                        ...rest
                    };
                    // 设置 idtrust_user cookie 以便后续使用
                    setUserCookie(res, normalizedUserInfo);
                    return res.json({ success: true, data: normalizedUserInfo, fromCache: false });
                }
            } catch (e) {
                log.warn(`[Auth] 解析 ep_jwt_token 失败: ${e.message}`);
            }
        }

        // 无缓存，需要浏览器认证
        log.info('[Auth] 无缓存，需要浏览器认证');
        res.json({ success: false, authRequired: true });
    } catch (error) {
        log.error('[Auth] /api/auth/userinfo 错误:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// 辅助函数：从请求中获取指定 cookie 的值
function getCookieValue(req, cookieName) {
    const cookies = req.headers.cookie || '';
    const match = cookies.match(new RegExp(`${cookieName}=([^;]+)`));
    return match ? match[1] : null;
}

// 辅助函数：解析 JWT payload
function parseJwtPayload(token) {
    try {
        const parts = token.split('.');
        if (parts.length !== 3) return null;
        const payload = parts[1];
        // Base64url 解码
        const decoded = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        const userInfo = JSON.parse(decoded);

        // 检查 token 是否过期
        if (userInfo.exp) {
            const now = Math.floor(Date.now() / 1000);
            if (userInfo.exp < now) {
                log.info(`[Auth] ep_jwt_token 已过期 exp=${userInfo.exp} now=${now}`);
                return null;
            }
        }

        return userInfo;
    } catch (e) {
        log.warn(`[Auth] 解析 JWT payload 失败: ${e.message}`);
        return null;
    }
}

/**
 * 触发登录（触发浏览器跳转到 IDTrust）
 * GET /api/auth/login
 *
 * 返回 IDTrust 授权页面地址，前端跳转
 */
router.get('/login', async (req, res) => {
    if (isIdtrustBypassed(req) && req.query.platform_module !== '1') {
        return res.status(400).json({ error: '该IP无需登录认证' });
    }

    if (!isEnabled()) {
        return res.status(400).json({ error: 'IDTrust 登录未启用' });
    }

    const cfg = getIdtrustConfig();
    const state = await platformSession.begin(req, res);

    // 动态生成 redirect_uri（根据请求的 Host 和端口）
    const redirectUri = `${req.protocol}://${req.get('host')}${PUBLIC_BASE_PATH}/oauth/callback`;

    const params = new URLSearchParams({
        response_type: 'code',
        client_id: cfg.client_id,
        redirect_uri: redirectUri,
        scope: cfg.scope,
        state: state
    });

    const authorizeUrl = `${cfg.server_url}/oauth2/authorize?${params.toString()}`;
    log.info(`[Auth] 生成授权 URL: ${authorizeUrl}, redirect_uri: ${redirectUri}`);

    res.json({ success: true, authorizeUrl });
});

// 本机调试实例才启用测试登录，签发与正式模块相同格式的服务端会话。
router.post('/test-login', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!platformSession.canTestLogin(req)) {
        return res.status(404).json({ success: false, error: '测试登录未启用' });
    }
    try {
        const actor = await platformSession.issueTest(req, res);
        if (!actor) return res.status(403).json({ success: false, error: '测试登录需要从本机页面发起' });
        setUserCookie(res, { username: 'test', userid: '99999', name: '99999', user_name: 'test', group: '/test' });
        return res.json({ success: true, data: actor });
    } catch (err) {
        log.warn('[Auth] 测试登录失败: ' + err.message);
        return res.status(503).json({ success: false, error: '暂时无法建立测试会话，请检查调试数据库' });
    }
});

/**
 * OAuth 回调处理函数（导出供 server.js 在 /oauth/callback 路径使用）
 * @param {object} req - 请求对象
 * @param {object} res - 响应对象
 */
async function handleOAuthCallback(req, res) {
    try {
        const { code, state, error } = req.query;

        if (error) {
            log.error('[Auth] OAuth 回调错误:', error);
            return res.redirect(PUBLIC_BASE_PATH + '/?auth_error=' + encodeURIComponent(error));
        }

        if (!code) {
            return res.redirect(PUBLIC_BASE_PATH + '/?auth_error=' + encodeURIComponent('缺少授权码'));
        }

        // 动态生成 redirect_uri
        const redirectUri = `${req.protocol}://${req.get('host')}${PUBLIC_BASE_PATH}/oauth/callback`;

        // 换取 token
        const tokenResult = await exchangeCodeForToken(code, redirectUri);
        if (!tokenResult.access_token) {
            return res.redirect(PUBLIC_BASE_PATH + '/?auth_error=' + encodeURIComponent('获取 token 失败'));
        }

        // 获取用户信息
        const userInfo = await getUserInfo(tokenResult.access_token);
        log.info(`[Auth] IDTrust 返回原始用户信息: ${JSON.stringify(userInfo)}`);

        // 转换字段名：IDTrust 返回 name/sub_account/username
        // name = 工号, username = 用户姓名, sub_account = 子账号
        // 注意：不要让 ...userInfo 覆盖前面的字段
        const { name, username, group: groupField, ...rest } = userInfo;
        const normalizedUserInfo = {
            username: username,
            group: groupField || '',
            userid: name,
            user_name: username || name || userInfo.user_name,
            name: name,
            sub_account: userInfo.sub_account,
            desc: userInfo.desc,
            role: userInfo.role,
            ...rest
        };

        // 保存到 cookie
        log.info(`[Auth] 准备保存到 cookie: ${JSON.stringify(normalizedUserInfo)}`);
        setUserCookie(res, normalizedUserInfo);
        log.info(`[Auth] OAuth 回调登录成功: ${normalizedUserInfo.username}`);
        try { await platformSession.issue(req, res, state, name); }
        catch (err) { log.warn('[Auth] 新模块会话未建立: ' + err.message); }

        // 重定向到首页
        res.redirect(PUBLIC_BASE_PATH + '/');
    } catch (error) {
        log.error('[Auth] OAuth 回调错误:', error.message);
        res.redirect(PUBLIC_BASE_PATH + '/?auth_error=' + encodeURIComponent(error.message));
    }
}

/**
 * 登出
 * POST /api/auth/logout
 */
router.post('/logout', async (req, res) => {
    await platformSession.revoke(req, res).catch(err => log.warn('[Auth] 新模块会话撤销失败: ' + err.message));
    // 清除本地 cookie
    clearUserCookie(res);

    // 可选：调用 IDTrust 登出
    // 注意：这需要 access_token，如果已清除需要从请求中获取
    const userInfo = getUserFromCookie(req);
    if (userInfo && userInfo.access_token) {
        // 异步调用 IDTrust 登出，不阻塞响应
        requestIdtrust(
            getIdtrustConfig().server_url,
            '/oauth2/user_logout',
            'POST',
            { access_token: userInfo.access_token },
            true
        ).catch(err => {
            log.warn('[Auth] IDTrust 登出调用失败:', err.message);
        });
    }

    log.info('[Auth] 用户登出');
    res.json({ success: true });
});

/**
 * 初始化认证模块
 * @param {object} opsDbPool - 数据库连接池
 * @returns {Router} 认证路由
 */
function init(opsDbPool, options) {
    platformSession.init(opsDbPool, options);
    log.info('[Auth] 认证模块初始化');
    return router;
}

module.exports = { init, handleOAuthCallback, getCurrentUser };
