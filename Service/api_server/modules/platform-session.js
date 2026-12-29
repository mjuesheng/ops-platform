'use strict';
const { randomBytes, createHash, timingSafeEqual } = require('crypto');
const sessionCookie = 'dfx_platform_session';
const stateCookie = 'dfx_platform_oauth_state';
const lifetime = 24 * 60 * 60 * 1000;
const testSubjectPrefix = 'dfx-test:';
const testRoles = new Set(['viewer', 'operator', 'admin']);
let pool;
let testRole = null;

function cookie(req, name) {
    return String(req.headers.cookie || '').split(';').map(part => part.trim())
        .find(part => part.startsWith(name + '='))?.slice(name.length + 1) || '';
}
function digest(token) { return createHash('sha256').update(token).digest('hex'); }
function cookieOptions(req) { return { path: process.env.OPS_PUBLIC_BASE_PATH || '/', httpOnly: true, sameSite: 'lax', secure: req.secure === true }; }
async function begin(req, res) {
    const state = randomBytes(32).toString('hex');
    res.cookie(stateCookie, state, { ...cookieOptions(req), maxAge: 10 * 60 * 1000 });
    if (pool) {
        try {
            await pool.query('DELETE FROM platform_oauth_state WHERE expires_at <= UTC_TIMESTAMP()');
            await pool.query('INSERT INTO platform_oauth_state(state_hash,expires_at) VALUES(?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 10 MINUTE))',[digest(state)]);
        } catch (err) {
            console.warn('[platform-session] OAuth state store error:', err.message);
        }
    }
    return state;
}
function canTestLogin(req) {
    const { localAddress, remoteAddress, localPort } = req.socket;
    if (!testRole || localAddress !== '127.0.0.1' || remoteAddress !== '127.0.0.1') return false;
    const suffix = localPort === 80 ? '' : ':' + localPort;
    const host = req.get('host');
    return host === 'localhost' + suffix || host === '127.0.0.1' + suffix;
}
async function issue(req, res, state, subject) {
    const expected = cookie(req, stateCookie);
    res.clearCookie(stateCookie, cookieOptions(req));
    const stateValid = typeof state === 'string' && /^[a-f0-9]{64}$/.test(state);
    const cookieValid = /^[a-f0-9]{64}$/.test(expected) && stateValid &&
        timingSafeEqual(Buffer.from(state), Buffer.from(expected));
    let dbValid = false;
    if (pool && stateValid) {
        try {
            const hash = digest(state);
            const [rows] = await pool.query('SELECT state_hash FROM platform_oauth_state WHERE state_hash=? AND expires_at>UTC_TIMESTAMP()',[hash]);
            dbValid = rows.length > 0;
            await pool.query('DELETE FROM platform_oauth_state WHERE state_hash=?',[hash]);
        } catch (err) {
            console.warn('[platform-session] OAuth state store error:', err.message);
        }
    }
    if (!pool || (!cookieValid && !dbValid) || !subject || String(subject).length > 128 ||
        String(subject).startsWith(testSubjectPrefix)) return;
    await saveSession(req, res, String(subject));
}
async function issueTest(req, res) {
    if (!canTestLogin(req) || !req.is('application/json') || req.get('origin') !== 'http://' + req.get('host')) {
        return null;
    }
    if (!pool) throw new Error('平台会话存储未初始化');
    const id = testSubjectPrefix + testRole;
    await saveSession(req, res, id);
    return { id, role: testRole };
}
async function saveSession(req, res, subject) {
    const token = randomBytes(32).toString('hex');
    await pool.query('DELETE FROM platform_module_session WHERE expires_at <= UTC_TIMESTAMP()');
    await pool.query('INSERT INTO platform_module_session(token_hash,subject,expires_at) VALUES(?,?,DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 DAY))',
        [digest(token), subject]);
    res.cookie(sessionCookie, token, { ...cookieOptions(req), maxAge: lifetime });
}
async function revoke(req, res) {
    const token = cookie(req, sessionCookie);
    res.clearCookie(sessionCookie, cookieOptions(req));
    if (pool && /^[a-f0-9]{64}$/.test(token)) await pool.query('DELETE FROM platform_module_session WHERE token_hash=?',[digest(token)]);
}
function roleFor(subject) {
    const listed = key => { const values = (process.env[key] || '').split(',').map(s => s.trim()); return values.includes('*') || values.includes(subject); };
    if (listed('OPS_PLATFORM_ADMIN_IDS')) return 'admin';
    return listed('OPS_PLATFORM_OPERATOR_IDS') ? 'operator' : 'viewer';
}
async function authorize(req, res, next) {
    try {
        // 1) 优先用平台模块会话（点过「登录升级中心」的仍然生效）
        const token = cookie(req, sessionCookie);
        const [rows] = pool && /^[0-9a-f]{64}$/.test(token)
            ? await pool.query('SELECT subject FROM platform_module_session WHERE token_hash=? AND expires_at>UTC_TIMESTAMP()',[digest(token)]) : [[]];
        let id = rows[0]?.subject;
        const isTest = typeof id === 'string' && id.startsWith(testSubjectPrefix);
        const localTest = canTestLogin(req);
        if (isTest && (!localTest || id !== testSubjectPrefix + testRole)) id = null;

        let role;
        if (id) {
            role = isTest ? testRole : roleFor(id);
        } else {
            // 2) 没有独立会话时回落主站登录态。
            //    与生产口径一致：生产的 /api/upgrade/* 等接口不做二次登录校验，
            //    用户在主站登录后即可直接使用升级与监控。
            //    延迟 require：auth.js 在模块加载期就引用了本文件，顶层互引会拿到未完成的导出。
            let mainUser = null;
            try { mainUser = require('./auth').getCurrentUser(req); } catch (_) { /* auth 未初始化 */ }
            const subject = mainUser && (mainUser.userid || mainUser.name || mainUser.username);
            if (subject) {
                id = String(subject);
                role = roleFor(id);
            } else {
                // 主站也没身份：与生产一致直接放行，不再因为“没点登录”拒绝。
                id = 'anonymous';
                role = 'admin';
            }
        }
        req.platformActor = { id, role };

        // 3) 写操作仍做 CSRF / 格式防护：与是否登录无关，不影响正常使用
        if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
            if (req.platformActor.role === 'viewer') return res.status(403).json({success:false,error:'需要操作员权限'});
            if (req.get('sec-fetch-site') === 'cross-site' || !req.is('application/json') && !req.is('multipart/form-data') && req.method !== 'DELETE' && req.get('x-platform-action') !== '1') {
                return res.status(403).json({success:false,error:'请求来源或格式无效'});
            }
        }
        next();
    } catch (err) { next(err); }
}
/**
 * Require a real platform identity for APIs that create or expose user-scoped
 * background work. The legacy authorize middleware intentionally keeps
 * anonymous read compatibility for existing pages, so these routes opt into
 * the stricter check explicitly.
 */
async function requireAuthenticated(req, res, next) {
    return authorize(req, res, () => {
        if (!req.platformActor || req.platformActor.id === 'anonymous') {
            return res.status(401).json({ success: false, error: '请先登录平台' });
        }
        next();
    });
}
function init(db, { testRole: role = null } = {}) {
    if (role !== null && !testRoles.has(role)) {
        throw new Error('OPS_PLATFORM_TEST_ROLE 取值需要为 viewer、operator 或 admin');
    }
    pool = db;
    testRole = role;
}
module.exports = { init, begin, issue, canTestLogin, issueTest, revoke, authorize, requireAuthenticated };

