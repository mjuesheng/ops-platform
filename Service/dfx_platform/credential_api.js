/**
 * credential_api.js —— 平台凭据管理的 HTTP 接口
 *
 * 两个用途：
 *  1. 页面维护凭据（人填写/更换/删除），现在存服务端，不再只存浏览器 cookie；
 *  2. 执行机上的技能按 服务标识 + 地址 取一份可用凭据去访问外部服务。
 *
 * 第 2 点是新增的：技能跑在客户机上，读不到任何人的浏览器 cookie，
 * 而拉经验库/知识库必须认证。所以必须有一个服务端出口。
 *
 * 不限于 GitLab：`provider` 区分服务（gitlab/crh/qianliu/...），
 * 新增服务不需要新接口，只是换一个 provider 值。
 *
 * 安全约束（比普通接口严）：
 *  - 取用接口返回的是**明文凭据**，只允许已登录用户取，且只返回
 *    该用户自己或平台共享的凭据；
 *  - 所有写操作记日志，日志里只有脱敏后的值；
 *  - 列表接口永不返回明文，只给语义字段。
 */
const express = require('express');
const logger = require('../utils/logger');
const log = logger.createLogger('credential');
const { getCurrentUser } = require('../api_server/modules/auth');
const store = require('./credential_store');
const verifier = require('./credential_verify');
const writeProbe = require('./credential_write_probe');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    store.init(dbPool);
    return router;
}

const router = express.Router();

/** 工号。身份一律以服务端解析为准，绝不信任请求体。 */
function actor(req) {
    const u = getCurrentUser(req);
    if (!u) return null;
    const id = u.userid || u.name || u.username;
    return id != null ? { id: String(id), name: u.user_name || u.name || null } : null;
}

function fail(res, e, fallback = 500) {
    res.status(e.status || fallback).json({ success: false, error: e.message });
}

/** provider 一律小写归一；空则用默认（gitlab）。 */
function providerOf(req) {
    return store.normProvider(req.query.provider || (req.body && req.body.provider));
}

/**
 * GET /api/credentials?provider=gitlab
 * 列出「我的 + 平台共享」的凭据（不含明文）。不传 provider 则列全部服务。
 */
router.get('/api/credentials', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const rows = await store.list({
            ownerId: a.id,
            provider: req.query.provider || undefined,
        });
        res.json({
            success: true,
            credentials: rows.map(r => ({
                id: r.id, provider: r.provider, host: r.host,
                owner_id: r.owner_id, owner_name: r.owner_name,
                mine: r.owner_id === a.id,
                // 前端据此决定"要不要自动验一次"：gitlab 类走 git 探测，
                // 排障平台/Gitea 经验库走只读 HTTP 探测（主机名单来自配置）
                verifiable: r.provider === 'gitlab' || verifier.isHttpOnlyHost(r.host),
                // 权限列的显示依据：git 推送探测 / 仓库 permissions / 不涉及。
                // 按主机判断而不是 provider：校验本身也是按主机分流的。
                write_check: verifier.writeCheckability(r.host),
                label: r.label, is_default: !!r.is_default,
                scope: r.scope, secret_type: r.secret_type,
                note: r.note, enabled: !!r.enabled,
                checked_at: r.checked_at, check_error: r.check_error,
                update_time: r.update_time,
            })),
        });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * POST /api/credentials
 * body: { provider?, host, secret, label?, scope?, note?, username?,
 *         secret_type?, extra?, is_default?, shared? }
 *
 * 同一域名下一个人可以有多个凭据（不同项目/权限/用途），用 `label` 区分。
 * 同一 provider + host + owner + label 重复保存就是更新那一条。
 *
 * `shared: true` 写平台共享凭据（owner_id=''）——只有维护者才能这么做，
 * 否则任何人都能覆盖掉别人依赖的共享凭据。
 */
router.post('/api/credentials', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const b = req.body || {};
        const shared = !!b.shared;
        if (shared && !canManageShared(a.id)) {
            return res.status(403).json({
                success: false, error: 'FORBIDDEN',
                message: '只有平台维护者能修改共享凭据；个人凭据请不要勾选"共享"',
            });
        }
        // 保存时就要求写清协议，而不是等校验时才报错：纯域名没法判断
        // 对面是 http 还是 https，猜错要么连不上、要么把 token 送上明文通道。
        // 到校验那步才拒绝的话，库里已经躺了一条不知道怎么连的记录。
        if (b.host && !store.hasExplicitScheme(b.host)) {
            return res.status(400).json({
                success: false, error: 'NO_SCHEME',
                message: `地址必须带协议前缀：请写 https://${String(b.host).replace(/^\/+/, '')}`
                    + '（或 http://，若该主机只开了 80 端口——注意 http 是明文传输）',
            });
        }
        const r = await store.upsert({
            provider: providerOf(req),
            host: b.host, secret: b.secret, label: b.label,
            scope: b.scope, note: b.note, username: b.username,
            secretType: b.secret_type, extra: b.extra,
            isDefault: !!b.is_default,
            ownerId: shared ? '' : a.id,
            ownerName: shared ? null : a.name,
            createdBy: a.id,
        });
        res.json({ success: true, ...r, shared });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * DELETE /api/credentials/:host?provider=gitlab&shared=1&label=日常
 * DELETE /api/credentials?host=https%3A%2F%2Fh&provider=...
 *
 * 不传 label 则删该归属全部。两条路由是同一个处理器：规范化后的 host 含
 * `https://`，放进路径会被 Express 按 `/` 切成多段，所以调用方可以改走 query。
 */
router.delete(['/api/credentials/:host', '/api/credentials'], async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const shared = req.query.shared === '1' || req.query.shared === 'true';
        if (shared && !canManageShared(a.id)) {
            return res.status(403).json({ success: false, error: 'FORBIDDEN' });
        }
        const label = req.query.label ? String(req.query.label) : null;
        const provider = providerOf(req);
        // host 现在带协议（`https://h`），放进路径会被 Express 按 `/` 切开，
        // 所以允许从 query 传一份完整的；两者最终都过 normHost 归一。
        const rawHost = req.query.host ? String(req.query.host) : req.params.host;
        const ok = await store.remove(rawHost, shared ? '' : a.id, label, { provider });
        log.info(`[credential] 删除 provider=${provider} host=${store.normHost(rawHost)} ` +
            `owner=${shared ? '(共享)' : a.id} label=${label || '(全部)'} ok=${ok}`);
        res.json({ success: ok });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * POST /api/credentials/verify  校验一条凭据是否真的可用
 *
 * body: {host, secret?, provider?, label?, probe_path?}
 *  - 不给 secret：校验库里已存的那条（按 host/owner/label 取明文）
 *  - 给 secret  ：校验这条新输入（覆盖前先试一下）
 *
 * 实现用 `git ls-remote`，不用 /api/v4/user —— 后者是 GitLab 专用，
 * 对 Gitea 主机永远 404（实测 git-common-shenma 就是 Gitea），会被误报成
 * "token 失效"。凭据的用途本来就是 git 操作，能不能 ls-remote 通才是判据。
 *
 * 结论回写 ops_credential.check_error：页面按它显示状态，所以**成功要把旧错误
 * 清掉**，否则修好之后还会一直显示当初那次失败。
 *
 * 安全：secret 不写日志、不回显；结果只含判定与原因。
 */
router.post('/api/credentials/verify', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });

        const provider = providerOf(req);
        const inputSecret = req.body.secret ? String(req.body.secret) : null;
        // 统一规范化：输入 `mq.code.sangfor.org` / `http://MQ...` / 末尾带斜杠
        // 都应落到同一个字符串，否则查库查不到、提示也对不上。
        let host = store.normHost(req.body.host);
        let probePath = String(req.body.probe_path || '');
        let secret = inputSecret;
        let username = req.body.username ? String(req.body.username) : null;
        // 主机根被重定向到登录页时的备选探测路径（来自 note 里的来源仓库）
        let candidatePaths = [];
        // 只有针对"库里那条"的结果才回写状态；临时输入的试验不落库。
        let stored = null;

        if (!secret) {
            stored = await store.find(host, {
                provider, ownerId: a.id, label: req.body.label || undefined,
            });
            if (!stored) {
                return res.status(404).json({ success: false, error: 'CREDENTIAL_NOT_FOUND' });
            }
            secret = stored.secret;
            username = username || stored.username;
            host = stored.host;
            const t = verifier.probeTargetFor(stored);
            if (!probePath) probePath = t.probePath;
            candidatePaths = t.candidatePaths || [];
        }
        if (!host) return res.status(400).json({ success: false, error: 'HOST_REQUIRED' });

        const r = await verifier.verifyCredential({
            host, secret, username: username || 'oauth2', probePath, candidatePaths,
        });
        // 只记判定，绝不记录 secret 本身
        log.info(`[credential] 校验 provider=${provider} host=${host} ` +
            `owner=${a.id} ok=${r.ok} code=${r.code || '-'}`);

        // 读得通不代表能写，而"能不能写"以前是人手勾的，常与实际不符
        // （实测有 token 能 push 却被记成只读）。这里顺手实测一次，
        // 结果直接写回 scope 列。
        let write = null;
        if (r.ok && r.transport === 'http') {
          // 排障平台 / Gitea 经验库走只读 HTTP 校验，不能跑 git push（只会超时并
          // 给出误导性的 can_write=false）。两类主机要分开说：
          if (r.write_check === 'repo_permissions') {
            // Gitea 的仓库元信息自带 permissions.push，等价于"能不能推"，
            // 而且只是读了一个 GET，没有实际写入。
            write = r.can_write === null
              ? { can_write: null, code: 'UNKNOWN', message: '经验库仓库未返回 permissions，无法判定写权限' }
              : {
                can_write: r.can_write,
                code: r.can_write ? 'WRITABLE' : 'READ_ONLY',
                message: r.can_write
                  ? '按经验库仓库的 permissions.push 判定为可写（只读检查，未实际写入）'
                  : '按经验库仓库的 permissions.push 判定为只读',
              };
          } else {
            // 排障平台只有读接口，"写权限"不适用；这不是"没测出来"
            write = {
              can_write: null,
              code: 'NOT_APPLICABLE',
              message: '该主机只做只读校验，不涉及写权限',
            };
          }
        } else if (r.ok) {
          write = await writeProbe.probeWrite({
            host,
            secret,
            username: username || 'oauth2',
            // 探测用实际读通的仓库；verify 换过备选路径时用实际生效的那个
            repoPath: r.probePath || probePath,
          });
          log.info(`[credential] 写权限探测 provider=${provider} host=${host} ` +
            `owner=${a.id} can_write=${write.can_write} code=${write.code || '-'}`);
        }

        if (stored) {
            try {
                await store.markChecked(stored.host, stored.owner_id || '', r.ok,
                    r.ok ? '' : `${r.code ? r.code + ' ' : ''}${r.message}`,
                    { provider, label: stored.label });
            } catch (e) {
                // 回写失败不影响本次判定结果，但要说清楚
                log.warn(`[credential] 校验结果回写失败 host=${stored.host}: ${e.message}`);
            }
            // 写权限只回写**明确结论**；探测不出结果（write.can_write === null）
            // 就保持原值，不能因为一次网络抖动把可写的凭据降级成只读
            if (write && write.can_write !== null) {
                try {
                    await store.setScope(stored.host, stored.owner_id || '',
                        write.can_write ? 'write' : 'read',
                        { provider, label: stored.label });
                } catch (e) {
                    log.warn(`[credential] 写权限回写失败 host=${stored.host}: ${e.message}`);
                }
            }
        }
        // 回显规范化后的地址，让人看出"你写的这个会被当成什么"
        res.json({
            success: true, ok: r.ok, code: r.code || null, message: r.message,
            // 凭据归属的身份（provider/username/name/email）；判断不出时为 null。
            // 单独给字段而不是塞进 message，页面要把它显示在"谁"的位置。
            identity: r.identity || null,
            // 实测写权限：true/false 为明确结论，null 表示这次判不了
            can_write: write ? write.can_write : null,
            can_write_message: write ? write.message : null,
            // 写权限是怎么判的：git 推送探测 / 仓库 permissions / 不涉及。
            // 页面据此决定权限列显示"不涉及"还是"未测"。
            write_check: r.write_check || null,
            host: store.normHost(host), probe_path: probePath || null,
        });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * GET /api/credentials/resolve?provider=gitlab&host=xxx&label=yyy&scope=read
 *
 * 取一份可用于该服务的凭据（**返回明文**）。
 *
 * 这是给执行机上的技能用的：技能没有浏览器 cookie，但需要有凭据才能拉库。
 * 优先级与服务端一致（个人 > 共享）；同一归属下按 label 指定，没指定则用默认。
 *
 * 安全说明：明文出现在响应体里，因此：
 *  - 必须 HTTPS 传输（平台已由前置反代提供）；
 *  - 不落访问日志（本接口**不打印任何 query/响应内容**）；
 *  - 调用方只能拿到「自己或平台共享」的凭据，不能按地址横向拿别人的。
 */
router.get('/api/credentials/resolve', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const provider = providerOf(req);
        const host = store.normHost(req.query.host);
        if (!host) return res.status(400).json({ success: false, error: '缺少 host' });
        const label = req.query.label ? String(req.query.label) : undefined;
        const scope = req.query.scope === 'write' ? 'write' : 'read';
        const cred = await store.find(host, { provider, ownerId: a.id, label, scope });
        if (!cred) {
            return res.status(404).json({
                success: false, error: 'NO_CREDENTIAL',
                message: `没有 ${host} 的可用凭据，请先在凭据管理里添加`,
            });
        }
        // 只记"谁取了哪个地址的哪个归属/哪条"，不记凭据本身
        log.info(`[credential] 取用 provider=${provider} host=${host} ` +
            `owner=${cred.owner_id || '(共享)'} label=${cred.label || '-'} ` +
            `scope=${cred.scope} by=${a.id}`);
        res.json({
            success: true, provider, host,
            username: cred.username || '',
            secret: cred.secret,
            scope: cred.scope,
            owner_id: cred.owner_id || null,
            label: cred.label || null,
            secret_type: cred.secret_type || 'token',
            extra: cred.extra_json ? safeJson(cred.extra_json) : null,
        });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * GET /api/credentials/secret?provider=gitlab&host=xxx&label=yyy
 * 查看**某一条**已保存凭据的明文（页面上"查询当前已填的 token"用）。
 *
 * 与 `/resolve` 的区别：resolve 是给执行机技能"按用途挑一条"，会按
 * 优先级自动选（默认/共享）；这里是人在维护页点名要看**那一条**，
 * 必须精确匹配 host + label，不做优先级挑选，否则看到的可能是别人的。
 *
 * 权限：只返回**本人**的凭据。共享凭据不在这里下发——共享条目是多人
 * 共同依赖的，谁都能读出明文等于把口令公开；要改请走覆盖。
 */
router.get('/api/credentials/secret', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const provider = providerOf(req);
        const host = store.normHost(req.query.host);
        if (!host) return res.status(400).json({ success: false, error: '缺少 host' });
        const label = req.query.label ? String(req.query.label) : 'default';

        // 不传 scope：查看明文与"这条能不能写"无关，读/写凭据都该能看。
        const cred = await store.find(host, { provider, ownerId: a.id, label });
        if (!cred || (cred.owner_id || '') !== a.id) {
            // 区分"是共享条目"和"根本没有"：共享条目不该被误认为丢失，
            // 但也不下发明文（多人依赖同一条，读出明文等于公开口令）。
            const shared = await store.find(host, { provider, ownerId: '', label });
            const isShared = !!(shared && (shared.owner_id || '') === '');
            return res.status(404).json({
                success: false,
                error: 'CREDENTIAL_NOT_FOUND',
                message: isShared
                    ? '这是平台共享凭据，不提供查看；如需更换请直接覆盖保存'
                    : '没有这一条凭据，或不属于当前登录用户',
            });
        }
        // 明文出现在响应里：只记"谁看了哪一条"，绝不记录内容
        log.info(`[credential] 查看明文 provider=${provider} host=${host} ` +
            `label=${label} by=${a.id}`);
        res.json({
            success: true,
            provider, host,
            label: cred.label || null,
            username: cred.username || '',
            secret: cred.secret,
            secret_type: cred.secret_type || 'token',
            scope: cred.scope,
        });
    } catch (e) {
        fail(res, e);
    }
});

function safeJson(text) {
    try { return JSON.parse(text); } catch (_) { return null; }
}

/**
 * 谁能改共享凭据：配置里的维护者工号列表。
 * 写在 credential.yaml 里，避免把身份硬编码进代码。
 */
function canManageShared(employeeId) {
    try {
        const cfg = require('../../config').loadCredentialConfig();
        const list = (cfg && cfg.credential && cfg.credential.shared_editors) || [];
        return list.map(String).includes(String(employeeId));
    } catch (_) {
        return false;
    }
}

module.exports = { init, router };
