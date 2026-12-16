/**
 * credential_store.js —— 平台凭据的存取（唯一凭据来源）
 *
 * 适用范围不限于 GitLab：任何"要认证才能访问的外部服务"都用这张表，
 * 用 provider 区分（gitlab/crh/qianliu/collect/dim/...）。新接一个服务
 * 只是多一个 provider 值，不需要建新表、新接口。
 *
 * 为什么要落到服务端：凭据原来存在浏览器 cookie（token）或 yaml 里（其余），
 * 前者只有前端能读，后者是明文进仓库。执行机上的技能要拉经验库/知识库，
 * 拿不到任何人的浏览器；平台推送 commit 也需要一个能追溯到人的身份。
 *
 * 铁律：
 *  - secret **绝不出现在日志、错误信息、API 响应里**。对外一律脱敏；
 *    需要明文的地方只有两处：拼接带认证的连接串、以及给已认证的调用方下发。
 *  - 取用时按优先级：个人凭据（owner_id=工号）> 平台共享凭据（owner_id=''）。
 *    个人凭据失效应该报错，而不是悄悄退回共享凭据——否则排查时会怀疑人生。
 *  - scope=read/write 是 git 语境的语义；只读路径取 read 或 write 都允许，
 *    写入路径只接受 write。其他 provider 不区分读写时忽略此项。
 */
const logger = require('../utils/logger');
const log = logger.createLogger('credential');

const DEFAULT_PROVIDER = 'gitlab';

let pool = null;

function init(dbPool) {
    pool = dbPool;
}

function normProvider(p) {
    const v = String(p || '').trim().toLowerCase();
    return v || DEFAULT_PROVIDER;
}

/**
 * host 的唯一规范化入口。**所有**写入、查询、校验、拼 git 地址都必须过这里，
 * 否则同一条凭据会因为写法不同而存成两行、或取用时匹配不上。
 *
 * 为什么必须保留协议：
 *  - 内网常见"只有 http 80 可用、443 不通"（实测 mq.code.sangfor.org），
 *    去掉协议就只能猜 https，猜错就是连不上；
 *  - 端口、子路径也属于地址的一部分（`https://h/group/repo` 直接可用）。
 *
 * 规范化规则（幂等，规范化后再规范化结果不变）：
 *  - 空 → 空串（单例密钥用）
 *  - 已带 http/https → 保留（`http://` 一定保留，因为那是有意为之，不是省略）
 *  - 无协议 → 补 `https://`（当前全内网默认；要 http 就显式写 `http://`）
 *  - 只小写 scheme 与 host，**路径大小写原样保留**（仓库路径可能区分大小写）
 *  - 去掉末尾斜杠
 */
function normHost(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
        const u = new URL(withScheme);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') {
            // 非 http(s) 协议（如 ssh://）这里只做小写归一，不强行改写
            return withScheme.replace(/\/+$/, '');
        }
        // URL 已自动把 protocol/hostname 小写；pathname 保持原样
        const path = (u.pathname || '').replace(/\/+$/, '');
        const port = u.port ? `:${u.port}` : '';
        return `${u.protocol}//${u.hostname}${port}${path}`;
    } catch (_) {
        // 真的不是网址（比如占位符）：小写、去尾斜杠，别瞎补
        return raw.replace(/\/+$/, '');
    }
}

/**
 * 用户有没有**明确**写过协议。
 *
 * 这一位决定了能不能替他改协议：写了 `http://` 是他知情后的选择，
 * 绝不能悄悄改成 https（token 会走明文/密文，方向不能猜）；没写才是
 * 可以据此探测的"纯域名"。
 */
function hasExplicitScheme(input) {
    return /^\s*[a-z][a-z0-9+.-]*:\/\//i.test(String(input || ''));
}

/**
 * 把规范化后的 host 重新变成给 git 用的 URL（补全 https、去尾斜杠）。
 * `verify` 与 `withAuth` 共用，保证"存进去什么样，用起来就是什么样"。
 */
function hostToUrl(host) {
    const h = normHost(host);
    if (!h) return '';
    return /^https?:\/\//i.test(h) ? h : `https://${h}`;
}

/** 从 URL 里取域名（不含协议/端口/路径）。认不出就返回 null。 */
function hostOf(url) {
    try {
        const u = new URL(String(url || ''));
        return u.hostname || null;
    } catch (_) {
        return null;
    }
}

/** 脱敏：用于日志与错误信息。只留前 4 位和后 4 位。 */
function mask(secret) {
    const t = String(secret || '');
    if (t.length <= 10) return t ? '***' : '';
    return `${t.slice(0, 4)}***${t.slice(-4)}`;
}

/** 把 `https://user:secret@host/...` 里的凭据换成 ***，用于任何可能带 URL 的输出。 */
function redactUrl(text) {
    return String(text || '').replace(/:\/\/[^@/\s]+@/g, '://***@');
}

/**
 * 取某服务某地址下可用的凭据。
 *
 * **一个人在同一 provider+host 下可能有多条凭据**（不同项目、不同权限），
 * 所以要按明确的顺序挑一个，而不是假设"一人一条"：
 *
 *   1. 指定了 label → 就用那条；
 *   2. 否则用本人 is_default=1 的那条；
 *   3. 都没有 → 用本人最新的（id 最大）那条；
 *   4. 本人没有 → 平台共享凭据（同样按 is_default → 最新）。
 *
 * @param {string} host        服务地址/域名
 * @param {object} [opts]
 * @param {string} [opts.provider] 服务标识，默认 'gitlab'
 * @param {string} [opts.ownerId]  工号；不传则只找共享凭据
 * @param {string} [opts.label]    指定用哪条
 * @param {'read'|'write'} [opts.scope]
 * @returns {Promise<{secret,username,scope,owner_id,label,id,provider,extra_json}|null>}
 *
 * 注意返回值带明文 secret，调用方不得把它写进日志或响应。
 */
async function find(host, opts = {}) {
    if (!pool) throw new Error('credential_store 未初始化（未调用 init）');
    const provider = normProvider(opts.provider);
    const h = normHost(host);
    if (!h) return null;
    const ownerId = opts.ownerId ? String(opts.ownerId) : null;
    const needWrite = opts.scope === 'write';
    // scope 是 git 语境；其他 provider 的 scope 列可能只是默认值，不做过滤。
    // `unknown`（还没探测写权限）**不排除**：刚保存的凭据若被当成"只读"
    // 会立刻取不到，而它很可能完全能写。宁可让它去试，失败了再由
    // 探测结果把 scope 落成 read。
    const scopeSql = provider === 'gitlab'
        ? (needWrite
            ? "AND scope IN ('write','unknown')"
            : "AND scope IN ('read','write','unknown')")
        : '';
    // host / note 不只是展示用：校验时按 host 回写状态，note 里记的
    // 来源仓库用来挑 ls-remote 的探测路径，所以一并取出来。
    const cols = 'id, provider, host, secret, username, scope, owner_id, label, '
        + 'is_default, extra_json, note';

    // 要写权限时，**已确认可写**的必须排在"未探测"前面：
    // 否则一张默认的只读凭据会把未知状态的凭据挡住，sangfor 那种
    // "明明是只读却当成默认"的情形又会回来。
    const orderSql = needWrite
        ? "ORDER BY (scope = 'write') DESC, is_default DESC, id DESC LIMIT 1"
        : 'ORDER BY is_default DESC, id DESC LIMIT 1';

    const pickAnyFor = async (owner) => {
        const [rows] = await pool.query(
            `SELECT ${cols} FROM ops_credential
              WHERE provider = ? AND host = ? AND owner_id = ? AND enabled = 1 ${scopeSql}
              ${orderSql}`, [provider, h, owner]);
        return rows[0] || null;
    };

    const pickFor = async (owner) => {
        if (!opts.label) return pickAnyFor(owner);
        const [exact] = await pool.query(
            `SELECT ${cols} FROM ops_credential
              WHERE provider = ? AND host = ? AND owner_id = ? AND label = ?
                AND enabled = 1 ${scopeSql}
              LIMIT 1`, [provider, h, owner, String(opts.label)]);
        if (exact[0]) return exact[0];
        // 指定了 label 但本人没有 → 报错，不回落到"本人别的凭据"：
        // 调用方按 label 取是为了用那份特定权限，换一条可能越权或权限不够。
        // 但共享凭据仍可兜底（无人值守场景常常只有共享凭据，没有 label）。
        return owner === '' ? pickAnyFor('') : null;
    };

    if (ownerId) {
        const own = await pickFor(ownerId);
        // 个人凭据存在但维度不满足（比如要 write 而他只有 read）时，
        // **不静默退回共享凭据**：那会让人以为用自己的身份推了，实际是平台的。
        // 显式指定了 label 时同理——找不到就报错，不猜。
        if (own) return own;
        if (opts.label) return null;
    }
    return pickFor('');
}

/**
 * 为某仓库地址取凭据，并把 secret 注入 URL。**git 专用**。
 * 取不到时返回 { error }，**不抛异常**——调用方需要给出可读的失败原因。
 *
 * @param {string} repoUrl
 * @param {object} [opts] 同上
 * @returns {Promise<{url:string, source:object}|{error:string}>}
 */
async function withAuth(repoUrl, opts = {}) {
    const hostname = hostOf(repoUrl);
    if (!hostname) return { error: `认不出仓库地址的域名：${redactUrl(repoUrl)}` };
    // 按"协议+域名+端口"去匹配，不能只用域名：`https://h:8443` 存下的凭据
    // 在 `find('h')` 下永远找不到。逐级回退是为了兼容早年只存域名的行。
    const u0 = new URL(repoUrl);
    const origins = [
        normHost(u0.origin),
        normHost(`${u0.protocol}//${u0.hostname}`),
        normHost(u0.hostname),
    ].filter((v, i, a) => v && a.indexOf(v) === i);

    let cred = null;
    let matched = null;
    for (const h of origins) {
        // eslint-disable-next-line no-await-in-loop
        cred = await find(h, Object.assign({ provider: 'gitlab' }, opts));
        if (cred) { matched = h; break; }
    }
    if (!cred) {
        const who = opts.ownerId ? `工号 ${opts.ownerId} 或平台共享` : '平台共享';
        return { error: `没有 ${hostname} 的可用凭据（找过${who}）` };
    }
    u0.username = cred.username || 'oauth2';
    u0.password = cred.secret;
    return {
        url: u0.toString(),
        source: { host: matched, owner_id: cred.owner_id, scope: cred.scope },
    };
}

/**
 * 写入/更新一条凭据（同 provider + host + owner + label 覆盖）。
 * 用于页面保存、以及部署时初始化共享凭据。
 */
async function upsert(p) {
    if (!pool) throw new Error('credential_store 未初始化（未调用 init）');
    const provider = normProvider(p.provider);
    const host = normHost(p.host);
    const secret = String(p.secret || '').trim();
    if (!secret) throw Object.assign(new Error('缺少凭据内容'), { status: 400 });
    // 允许 host 为空（单例密钥），但 gitlab 必须给域名，否则取用时无从匹配
    if (!host && provider === 'gitlab') {
        throw Object.assign(new Error('缺少域名'), { status: 400 });
    }

    const ownerId = p.ownerId ? String(p.ownerId) : '';
    const label = String(p.label || 'default').trim() || 'default';
    const username = String(p.username || (provider === 'gitlab' ? 'oauth2' : ''));
    // scope 不再是"人填的权限声明"，而是**实测结果**：
    //   write   = 探测到能 push
    //   read    = 探测到不能 push
    //   unknown = 还没探测过（刚保存 / 缺仓库路径）
    // 保存时不采信调用方给的 scope，一律先置 unknown，
    // 避免"勾了可写其实只读"这种声明与事实不符的情况再次出现。
    const scope = 'unknown';
    const secretType = String(p.secretType || 'token').trim() || 'token';
    const extraJson = p.extra && typeof p.extra === 'object'
        ? JSON.stringify(p.extra) : (p.extraJson || null);

    // 同一 provider+host+owner 下设 is_default 前先把别人的默认清掉，
    // 保证"每人每服务地址最多一个默认"，否则按 default 取用会不确定。
    if (p.isDefault) {
        await pool.query(
            `UPDATE ops_credential SET is_default = 0
              WHERE provider = ? AND host = ? AND owner_id = ?`,
            [provider, host, ownerId]);
    }

    await pool.query(
        `INSERT INTO ops_credential
            (provider, host, owner_id, owner_name, label, secret, secret_type,
             username, extra_json, scope, is_default, note, enabled, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
         ON DUPLICATE KEY UPDATE
            -- 只有**换了新密钥**才把 scope 退回 unknown：同一份密钥
            -- 再存一次（改备注/改默认）不该抹掉已经测出来的权限。
            scope = IF(secret = VALUES(secret) AND secret_type = VALUES(secret_type),
                       scope, 'unknown'),
            secret = VALUES(secret), secret_type = VALUES(secret_type),
            username = VALUES(username),
            extra_json = COALESCE(VALUES(extra_json), extra_json),
            is_default = VALUES(is_default),
            note = COALESCE(VALUES(note), note), owner_name = VALUES(owner_name),
            enabled = 1, update_time = NOW()`,
        [provider, host, ownerId, p.ownerName || null, label, secret, secretType,
            username, extraJson, scope, p.isDefault ? 1 : 0,
            p.note || null, p.createdBy || null]);
    log.info(`[credential] 保存 provider=${provider} host=${host || '(单例)'} ` +
        `owner=${ownerId || '(共享)'} label=${label} scope=${scope} ` +
        `default=${p.isDefault ? 1 : 0} secret=${mask(secret)}`);
    return { provider, host, owner_id: ownerId, label, scope, is_default: !!p.isDefault };
}

/**
 * 列表（**不含 secret 明文**），供页面展示。
 * 一人一个服务地址下可能有多条，按 label 区分。
 *
 * @param {object} [opts]
 * @param {string} [opts.provider] 只列某个服务；不传则列全部（页面按 provider 分组）
 * @param {string} [opts.ownerId]  不传则只列共享凭据
 * @param {boolean} [opts.includeOthers] 允许看全部人的（供维护者，默认 false）
 */
async function list(opts = {}) {
    if (!pool) throw new Error('credential_store 未初始化（未调用 init）');
    const ownerId = opts.ownerId ? String(opts.ownerId) : null;
    const cols = `id, provider, host, owner_id, owner_name, label, is_default, scope,
                  secret_type, note, enabled, checked_at, check_error,
                  created_by, update_time`;
    const where = [];
    const params = [];
    if (opts.provider) {
        where.push('provider = ?');
        params.push(normProvider(opts.provider));
    }
    // 没指定工号时只列共享凭据，避免把别人的凭据暴露给任意用户
    if (ownerId && !opts.includeOthers) {
        where.push("owner_id IN (?, '')");
        params.push(ownerId);
    } else if (!ownerId) {
        where.push("owner_id = ''");
    }
    const sql = `SELECT ${cols} FROM ops_credential`
        + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
        + ' ORDER BY provider, host, owner_id, label';
    const [rows] = await pool.query(sql, params);
    return rows;
}

/**
 * 删除某服务某地址下某归属的凭据。
 * 传 label 只删那一条；不传则删该归属在该地址下的全部（页面"整组删除"用）。
 */
async function remove(host, ownerId, label, opts = {}) {
    if (!pool) throw new Error('credential_store 未初始化（未调用 init）');
    const provider = normProvider(opts.provider);
    const h = normHost(host);
    const o = ownerId ? String(ownerId) : '';
    const [r] = label
        ? await pool.query(
            `DELETE FROM ops_credential
              WHERE provider = ? AND host = ? AND owner_id = ? AND label = ?`,
            [provider, h, o, String(label)])
        : await pool.query(
            'DELETE FROM ops_credential WHERE provider = ? AND host = ? AND owner_id = ?',
            [provider, h, o]);
    return r.affectedRows > 0;
}

/**
 * 回写**实测**出来的写权限（写进已有的 scope 列，不新增字段）。
 *
 * @param {string} host
 * @param {string} ownerId
 * @param {'write'|'read'|null} scope  null = 这次没判定出来，**保持原值**
 * @param {object} opts  {provider, label}
 *
 * 保持原值是关键：网络抖动/缺仓库路径导致探测不出结果时，
 * 若写成 read，就把一份可能可写的凭据永久降级了。
 */
async function setScope(host, ownerId, scope, opts = {}) {
    if (!pool) return;
    if (scope !== 'write' && scope !== 'read' && scope !== 'unknown') return;
    const provider = normProvider(opts.provider);
    const params = [scope, provider, normHost(host), ownerId ? String(ownerId) : ''];
    let labelSql = '';
    if (opts.label) {
        labelSql = ' AND label = ?';
        params.push(String(opts.label));
    }
    await pool.query(
        `UPDATE ops_credential SET scope = ?
          WHERE provider = ? AND host = ? AND owner_id = ?${labelSql}`, params);
}

/**
 * 记录一次验证结果（失败原因已脱敏）。
 *
 * 传了 `label` 就只写那一条：同一人在同一主机下可以有多条凭据，
 * 不带 label 会把所有行写成同一个状态，A 条验过了 B 条的错误也被抹掉。
 */
async function markChecked(host, ownerId, ok, error, opts = {}) {
    if (!pool) return;
    const provider = normProvider(opts.provider);
    // 失败原因里可能夹着带凭据的 URL，入库前必须脱敏。
    // 成功必须写 NULL：只传空串会留一个空错误，页面按"有 check_error"就
    // 认为失败，修好之后还会一直显示当初那次失败。
    const raw = String(redactUrl(error || '')).trim();
    const detail = ok || !raw ? null : raw.slice(0, 500);
    const params = [detail, provider, normHost(host),
        ownerId ? String(ownerId) : ''];
    let labelSql = '';
    if (opts.label) {
        labelSql = ' AND label = ?';
        params.push(String(opts.label));
    }
    await pool.query(
        `UPDATE ops_credential SET checked_at = NOW(), check_error = ?
          WHERE provider = ? AND host = ? AND owner_id = ?${labelSql}`, params);
}

module.exports = {
    init, find, withAuth, upsert, list, remove, markChecked, setScope,
    normHost, hostToUrl, hostOf, hasExplicitScheme, mask, redactUrl,
    normProvider, DEFAULT_PROVIDER,
};
