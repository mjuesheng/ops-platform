// 凭据校验：用 `git ls-remote` 判断一份凭据对该主机是否真的可用。
//
// 为什么不用 /api/v4/user
// -----------------------
// 那是 GitLab 的接口约定。实际环境里同一个"代码托管"角色可能是
// Gitea（API 在 /api/v1）、也可能是 GitLab，用 GitLab 的路径去问 Gitea
// 只会得到 404——看起来像"token 失效"，其实 token 好得很。
//
// 而且凭据的用途是 git clone/push，不是调 API。"能不能 ls-remote 通"
// 才是它到底有没有用的判据，对 Gitea / GitLab / 以后别的托管都成立。
//
// 传凭据的方式
// ------------
// 走 GIT_ASKPASS：token 不进入命令行参数（命令行能被同机其他用户 ps 看到），
// 也不进 URL（URL 会写进 .git/config 和错误信息）。askpass 脚本在临时目录，
// 用完即删。

const fs = require('fs');
const os = require('os');
const path = require('path');

// 只用来读两个主机的地址（collect_api.base_url / experience_git.repo_url），
// 避免把 troubleshoot 与经验库仓库写死在代码里。
const config = require('../../config');

const DEFAULT_TIMEOUT = 20 * 1000;

function redact(text) {
  return String(text || '').replace(/:\/\/[^@/\s]+@/g, '://***@');
}

// 地址规范化只有一份实现（在 credential_store）：存进去、查出来、拿去连
// 必须是同一个字符串，否则 `https://h:8443` 存下的凭据永远匹配不上。
// 这里保留同名导出只是为了调用方不必改，逻辑直接复用。
// eslint-disable-next-line global-require
const normalizeHost = (host) => require('./credential_store').hostToUrl(host);

// 是否写了协议前缀。用户只写域名时无法得知对面是 http 还是 https——
// 内网两种都常见，猜错要么连不上、要么把 token 送上明文通道。所以这里
// 不猜，直接要求写清楚。
// eslint-disable-next-line global-require
const hasExplicitScheme = (host) => require('./credential_store').hasExplicitScheme(host);

/**
 * 生成一个只输出既定用户名/密码的 askpass 脚本。
 * 内容不含用户输入的任意字符（凭据通过环境变量传入），避免脚本注入。
 */
function writeAskpass(dir) {
  const p = path.join(dir, 'askpass.sh');
  // %s 是 git 传进来的提示串，这里统一回答一次用户名、一次 token。
  // 用环境变量而不是写死内容，避免把 token 落到磁盘文件里。
  fs.writeFileSync(p, [
    '#!/bin/sh',
    'case "$1" in',
    '  *sername*) printf "%s" "$GIT_ASKPASS_USER" ;;',
    '  *) printf "%s" "$GIT_ASKPASS_PASS" ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o700 });
  return p;
}

/**
 * 校验一份凭据。
 * @param {Object} opts
 * @param {string} opts.host   主机（可带 scheme）
 * @param {string} opts.secret token / 密码
 * @param {string} [opts.username] 默认 oauth2（GitLab/Gitea 的 HTTP Basic 约定）
 * @param {string} [opts.probePath] 探测用的仓库路径（如 /group/repo），默认取主机根
 * @param {number} [opts.timeout]
 * @param {Function} [opts.runGit] 注入以便测试
 * @returns {Promise<{ok: boolean, code?: string, message: string, host: string}>}
 */
async function verifyCredential(opts = {}) {
  const {
    host, secret, username = 'oauth2', probePath = '', timeout = DEFAULT_TIMEOUT,
  } = opts;
  if (!host) return { ok: false, code: 'NO_HOST', message: '缺少主机地址', host: '' };
  if (!secret) return { ok: false, code: 'NO_SECRET', message: '缺少凭据内容', host };

  // 协议必须由人写清楚。不猜：内网里"443 不通、只有 80"和"只有 443"都常见，
  // 猜错就是连不上或把 token 送上明文通道，而且猜对了也让人不知道自己在用
  // 哪个协议。纯域名（如 `git.example.com`）一律拒绝，要求写 `https://` 或
  // `http://` ——报错里直接给出该怎么写，比背地里替他试更省事。
  if (!hasExplicitScheme(host)) {
    return {
      ok: false,
      code: 'NO_SCHEME',
      message: `地址必须带协议前缀：请写 https://${String(host).replace(/^\/+/, '')}`
        + '（或 http://，若该主机只开了 80 端口——注意 http 是明文传输）',
      host: String(host || '').trim(),
    };
  }
  // 不是 git 服务的主机（排障平台、Gitea 经验库）走各自只读的 HTTP 校验，
  // 不进入下面的 git ls-remote 流程 —— 对它们跑 git 只会得到"连不上"。
  const httpOnly = await verifyViaHttpProvider(host, secret, timeout, opts.getJson);
  if (httpOnly) return httpOnly;

  const target = `${normalizeHost(host)}${probePath}`;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credverify-'));
  let askpass;
  try {
    askpass = writeAskpass(dir);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: false, code: 'IO', message: `无法准备校验环境：${e.message}`, host };
  }

  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',      // 绝不卡在交互提示上
    GIT_ASKPASS: askpass,
    GIT_ASKPASS_USER: username,
    GIT_ASKPASS_PASS: secret,
    GIT_CONFIG_NOSYSTEM: '',       // 保留用户凭据配置以外的默认行为
  };

  // 身份探测可注入：测试不该依赖外部网络
  const lookup = opts.lookupIdentity === false
    ? null : (opts.lookupIdentity || lookupIdentity);

  try {
    const run = opts.runGit || defaultRunGit;
    const r = await run(['ls-remote', '--heads', target], { env, timeout });
    const stderr = redact(r.stderr || '');
    if (r.code === 0) {
      // 公开仓库**匿名**也能 ls-remote 通。只用 r.code 判断，一个错 token
      // 照样"可用"，而它一旦拿去 push 就失败。所以再跑一次去掉凭据的探测：
      // 匿名也通 ⇒ 这次成功不能证明凭据本身有效，如实说明。
      const anon = await run(['ls-remote', '--heads', target], {
        env: anonymousEnv(env), timeout,
      });
      if (anon.code === 0) {
        // 匿名也能读，就再问一次"这个 token 是谁"来补上凭据有效性这一环
        const id = lookup ? await lookup(host, secret) : null;
        if (id && !id.ok) {
          return { ok: false, code: id.code, message: id.message, host };
        }
        if (id && id.ok) {
          return {
            ok: true,
            code: 'PUBLIC',
            // 身份信息单独给字段，文案里不再重复用户名——
            // 页面要分两处显示（身份 / 结论），塞在一句话里没法分开
            message: `凭据被 ${id.label || id.provider} 接受。`
              + '该仓库允许匿名读取，所以读得通不额外证明权限。',
            identity: identityOf(id),
            host,
            probePath,
          };
        }
        return {
          ok: true,
          code: 'PUBLIC',
          message: '主机与仓库可达；该仓库允许匿名读取，因此凭据本身是否被接受'
            + '无法用只读方式证明。',
          host,
          probePath,
        };
      }
      return { ok: true, message: '可用', host, probePath };
    }
    const code = classify(stderr);
    // 只填了主机根时（没有仓库路径），`ls-remote <host>/` 对 GitLab/Gitea
    // 一律是 "remote: Not found."——那说明的是"根目录下没有这个仓库"，
    // 不是"token 无效"。这类主机把仓库放在 /<owner>/<repo> 下，根路径
    // 永远不可能是仓库。所以「没有路径」时的 NOT_FOUND 与重定向一样，
    // 都只是"还没拿到可用信号"，要走身份探测，不能报成凭据失败。
    const pathlessNotFound = code === 'NOT_FOUND' && !probePath;
    if ((code === 'UNKNOWN' && isLoginRedirect(stderr)) || pathlessNotFound) {
      const retried = await retryWithCandidates(opts, [probePath]);
      if (retried) return retried;
      // 换不到能读的仓库，就退一步问"这台机器认不认这份 token"，
      // 并且要问**两台都问**：git-common-shenma 是 Gitea（API 在
      // /api/v1），git.sangfor.com 是 GitLab（/api/v4）。以前这里只问
      // 一次就返回，遇到 Gitea 认不出 provider，文案里就只剩
      // "remote: Not found."，看着像 token 坏了。
      // 换不到能读的仓库，就退一步问"这台机器认不认这份 token"。
      // 两条链接（mq / git.sangfor.com）都是 GitLab：`/info/refs` 对任何
      // 未授权路径都 302 到登录页，用仓库路径判断好坏注定是死胡同。
      const id = lookup ? await lookup(host, secret) : null;
      if (id) {
        return {
          ok: id.ok,
          code: id.ok ? 'IDENTITY_ONLY' : id.code,
          message: id.ok
            ? `凭据被 ${id.label || id.provider} 接受。主机没给出可读仓库，`
              + 'clone 权限未验证；在备注里写上仓库地址即可连 clone 一起验。'
            : id.message,
          identity: id.ok ? identityOf(id) : null,
          host,
          probePath,
        };
      }
      return {
        ok: false,
        code: 'UNKNOWN',
        message: '无法判定：该路径未授权访问（被重定向到登录页），凭据是否有效'
          + '需要指定一个一定能读到的仓库路径（probe_path）再验一次。'
          + `原始错误：${describe(stderr)}`,
        host,
      };
    }
    let message = describe(stderr);
    const hint = opts.hint === false ? '' : await hintFor(host, code);
    if (hint) message += ` ${hint}`;
    return { ok: false, code, message, host };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 去掉 askpass 相关变量的环境：等价于"不提供任何凭据"。 */
function anonymousEnv(env) {
  const e = { ...env };
  delete e.GIT_ASKPASS;
  delete e.GIT_ASKPASS_USER;
  delete e.GIT_ASKPASS_PASS;
  // 有 GIT_ASKPASS 时 git 才问；删掉后只剩这几个开关，杜绝回落到终端提示
  e.GIT_TERMINAL_PROMPT = '0';
  return e;
}

/**
 * 按 stderr 归类失败原因。
 *
 * 顺序有讲究：**先看"根本没连上"，再按 HTTP 状态分**。
 * git 连不上时打到的是 `<url>/info/refs?service=...`，URL 里带着主机名，
 * 只要正则里写了 `404`/`403` 之类，就会被误判成"那台机器没有这个仓库"。
 * 当初 mq.code.sangfor.org 的真实报错是
 *   unable to access 'http://.../info/refs?service=git-upload-pack': connect ... timed out
 * 却被报成凭据失效，就是因为顺序反了。
 */
function classify(stderr) {
  const s = String(stderr || '').toLowerCase();
  // 1. 网络层：连不上、解析不到、被拒
  if (/timed? ?out|etimedout|connection refused|could not resolve|couldn't resolve|unable to access|failed to connect|no route to host|network is unreachable/.test(s)) {
    return 'NETWORK';
  }
  // 2. 认证层：用户名/密码/token 不对
  if (/authentication failed|could not read username|invalid username or password|http basic: access denied|\b401\b/.test(s)) {
    return 'AUTH';
  }
  // 3. 被重定向到登录页（`不能更新重定向的 url base` + /users/sign_in）。
  //    GitLab 对**不存在的仓库**也会把匿名请求重定向到登录页，所以这条
  //    既可能是"没认证"也可能是"路径不对"，不能一口咬定 token 失效。
  //    实测 git.sangfor.com 的 token 有效（/api/v4/user 返回 200），
  //    只是探测的仓库路径写错了，却在这里被报成"认证失败"。
  if (/sign_in|signin/.test(s) || /不能更新重定向|redirected to|url base/.test(s)) {
    return 'UNKNOWN';
  }
  // 4. 权限层：认证过了但不让看/不让下
  if (/not allowed to download|permission denied|forbidden|access denied|\b403\b/.test(s)) {
    return 'FORBIDDEN';
  }
  // 5. 目标不存在：仓库路径错或私有仓库不暴露
  if (/repository not found|not found|could not be found|\b404\b/.test(s)) {
    return 'NOT_FOUND';
  }
  return 'UNKNOWN';
}

function describe(stderr) {
  const code = classify(stderr);
  const first = String(stderr || '').split('\n').map(x => x.trim()).filter(Boolean)[0] || '未知错误';
  const table = {
    AUTH: '认证失败（凭据无效或已过期）',
    NOT_FOUND: '主机可达，但该路径不存在或无权限看到',
    NETWORK: '网络不通（连接超时或无法解析）',
    FORBIDDEN: '凭据有效但无权限',
    UNKNOWN: '校验未通过',
  };
  return `${table[code]}：${first}`;
}

/**
 * 主机根或猜测的路径被重定向到登录页 —— 无法判定凭据好坏。
 *
 * 这是最容易被误报成"凭据失效"的情形：GitLab / Gitea 对匿名请求
 * 都会跳登录页，而 git 的报错（`不能更新重定向的 url base`）既可能是
 * token 不对，也可能是这个路径根本不存在。**必须换个能确定存在的仓库
 * 再验一次**，否则会把人引去重新申请 token —— 实测 git.sangfor.com
 * 的 token 完全有效，只是探测路径写错了。
 */
function isLoginRedirect(stderr) {
  const s = String(stderr || '').toLowerCase();
  return /sign_in|signin/.test(s) || /不能更新重定向|url base/.test(s);
}

/**
 * 退路：直接问主机"这个 token 是谁"。
 *
 * 什么时候用：主机把所有未授权路径都 302 到登录页，`ls-remote` 拿不到
 * 任何可用信号（实测 mq.code.sangfor.org 与 git.sangfor.com 都是这样，
 * 两者的 token 用 API 查都是 200，但 git 侧永远是"重定向"）。
 *
 * 顺序是**先 GitLab 后 Gitea**，因为 Gitea 对 `/api/v4/user` 返回 404
 * 而 GitLab 对 `/api/v1/user` 也返回 404，先问 /v4 能一次问对最常见的
 * GitLab，问错了再问 /v1，两者都不会把 404 当成"token 无效"。
 * 但这只是**补充判据**：`ok:true` 的含义明确写成"被 API 接受"，
 * 不等同"能 clone"。
 *
 * @returns {Promise<null|{ok,code,provider,user,message}>} 认不出服务时 null
 */
async function lookupIdentity(host, secret, timeout = 8000) {
  if (!secret) return null;
  const base = normalizeHost(host).replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) return null;
  const probes = [
    // label 是文案里给人看的，值必须与 ops_credential.provider 一致
    { provider: 'gitlab', label: 'GitLab', url: `${base}/api/v4/user`, header: 'PRIVATE-TOKEN' },
    { provider: 'gitea', label: 'Gitea', url: `${base}/api/v1/user`, header: 'Authorization' },
  ];
  for (const p of probes) {
    // eslint-disable-next-line no-await-in-loop
    const r = await httpGetJson(p.url, {
      [p.header]: p.header === 'Authorization' ? `token ${secret}` : secret,
    }, timeout);
    if (r.status === 404) continue;   // 不是这个服务，换下一个
    if (r.status === 200 && r.json) {
      // 顺手把能拿到的身份信息都带出来：来源不同字段名不同
      // （GitLab: username/name；Gitea: login/full_name），
      // 页面要显示"这份凭据是谁的"，只留一个 id 不够用。
      const j = r.json;
      return {
        ok: true,
        provider: p.provider,
        label: p.label,
        user: j.username || j.login || j.name || '(未知)',
        name: j.name || j.full_name || null,
        email: j.email || j.email_verified_email || null,
        // 页面用它区分"只是身份通过"与"能读仓库"
        note: p.provider,
      };
    }
    if (r.status === 401 || r.status === 403) {
      return {
        ok: false,
        code: 'AUTH',
        provider: p.provider,
        message: `认证失败（凭据无效或已过期）：${p.label} 返回 HTTP ${r.status}`,
      };
    }
  }
  return null;
}

/** 极简 GET+JSON，避免为一两次探测引入 HTTP 客户端依赖。 */
function httpGetJson(url, headers, timeout) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    try {
      // eslint-disable-next-line global-require
      const u = new URL(url);
      // eslint-disable-next-line global-require
      const lib = u.protocol === 'https:' ? require('https') : require('http');
      const req = lib.request(u, { method: 'GET', headers, timeout }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d.toString(); });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(body); } catch (_) { /* 非 JSON 就留空 */ }
          done({ status: res.statusCode, json });
        });
      });
      req.on('timeout', () => { try { req.destroy(); } catch (_) { /* ignore */ } done({ status: 0, json: null }); });
      req.on('error', () => done({ status: 0, json: null }));
      req.end();
    } catch (_) {
      done({ status: 0, json: null });
    }
  });
}

/** 从任意写法的 host 里取出小写主机名；取不出返回空串。 */
function hostnameOf(host) {
  try {
    return new URL(normalizeHost(host)).hostname.toLowerCase();
  } catch (_) {
    return '';
  }
}

/** 从 https://host/owner/repo(.git) 里取出 { hostname, repoPath: '/owner/repo' } */
function splitRepoUrl(url) {
  try {
    const u = new URL(url);
    const repoPath = u.pathname.replace(/\.git$/, '').replace(/\/+$/, '');
    return { hostname: u.hostname.toLowerCase(), repoPath };
  } catch (_) {
    return { hostname: '', repoPath: '' };
  }
}

/**
 * 不是 git 仓库、只能走 HTTP 接口校验的主机。
 *
 * 这两个主机都不该用 `git ls-remote` 去探：排障平台根本不是 git 服务，
 * 用 git 只会得到一句"连不上"。所以按主机名分流到各自的只读 HTTP 校验。
 *
 * 主机名与仓库路径都从配置里取（不写死）：
 *   - collect.yaml     → collect_api.base_url          （排障平台）
 *   - experience_git.yaml → experience_git.repo_url     （Gitea 经验库）
 */
function httpOnlyStrategies() {
  const out = [];
  try {
    const base = config.loadCollectConfig?.()?.collect_api?.base_url;
    const h = base ? hostnameOf(base) : '';
    if (h) out.push({ kind: 'troubleshoot', hostname: h, base: normalizeHost(base).replace(/\/+$/, '') });
  } catch (_) { /* 配置缺失就当没有这个策略 */ }
  try {
    const repoUrl = config.loadExperienceGitConfig?.()?.experience_git?.repo_url;
    const { hostname, repoPath } = repoUrl ? splitRepoUrl(repoUrl) : {};
    if (hostname && repoPath) {
      out.push({ kind: 'gitea-experience', hostname, repoPath });
    }
  } catch (_) { /* 同上 */ }
  return out;
}

/**
 * troubleshoot：Bearer token 打个人信息接口，200 且 code=200 即有效。
 * 只读一次 GET，不写任何东西。
 */
async function verifyTroubleshoot(strategy, secret, timeout, getJson) {
  const base = strategy.base;
  const r = await getJson(`${base}/api/admin/user/profile/info`,
    { Authorization: `Bearer ${secret}` }, timeout);
  if (r.status === 0) {
    return { ok: false, code: 'NETWORK', message: '连不上排障平台，检查地址与网络', host: base };
  }
  if (r.status === 401 || r.status === 403) {
    return { ok: false, code: 'AUTH', message: `凭据无效：个人信息接口返回 ${r.status}`, host: base };
  }
  if (r.status !== 200) {
    return { ok: false, code: 'HTTP_ERROR', message: `个人信息接口返回 HTTP ${r.status}`, host: base };
  }
  const body = r.json || {};
  if (body.code !== undefined && Number(body.code) !== 200) {
    return {
      ok: false, code: 'AUTH',
      message: `凭据无效：接口返回 code=${body.code}${body.msg ? `（${body.msg}）` : ''}`,
      host: base,
    };
  }
  const d = body.data || {};
  return {
    ok: true,
    message: '凭据有效：已通过个人信息接口确认身份',
    host: base,
    transport: 'http',
    identity: {
      provider: 'collect',
      username: d.username || d.userName || null,
      name: d.nickname || d.name || null,
      email: d.email || null,
    },
    // 排障平台只用来读信息，没有"这个 token 能不能写"这回事。
    // 标成 not_applicable，页面显示"不涉及"，不能显示"未测"。
    can_write: null,
    write_check: 'not_applicable',
  };
}

/**
 * Gitea：先 /api/v1/user 确认 token 本身有效，再读经验库仓库的元信息。
 *
 * 为什么不直接请求 wiki 网页：Web 路由只认登录 cookie，不认 API token，
 * 拿 token 请求网页会被 SSO 重定向到登录页，会把有效 token 判成无效。
 * 仓库元信息接口同样能证明"这个 token 能进这个经验库"，且只有一次只读 GET，
 * 不 clone、不 push、不读 wiki 正文（即"非真实读写"）。
 *
 * 404 必须和 401 分开：私有仓库对无权者一律回 404（不暴露存在性），
 * 所以 404 = token 有效但没这个库的权限，不是 token 错。
 */
async function verifyGiteaExperience(strategy, secret, timeout, getJson) {
  const base = `https://${strategy.hostname}`;
  const hdr = { Authorization: `token ${secret}` };
  const user = await getJson(`${base}/api/v1/user`, hdr, timeout);
  if (user.status === 0) {
    return { ok: false, code: 'NETWORK', message: '连不上 Gitea，检查地址与网络', host: base };
  }
  if (user.status === 401 || user.status === 403) {
    return { ok: false, code: 'AUTH', message: `凭据无效：/api/v1/user 返回 ${user.status}`, host: base };
  }
  if (user.status !== 200 || !user.json) {
    return { ok: false, code: 'HTTP_ERROR', message: `/api/v1/user 返回 HTTP ${user.status}`, host: base };
  }
  const u = user.json;
  const identity = {
    provider: 'gitea',
    username: u.login || u.username || null,
    name: u.full_name || null,
    email: u.email || null,
  };

  const repo = await getJson(`${base}/api/v1/repos${strategy.repoPath}`, hdr, timeout);
  if (repo.status === 200) {
    // 仓库元信息里的 permissions 是 Gitea 按"当前 token 所属用户"算好的，
    // 读它就能知道能不能推，不需要真的 push 一次。
    const perms = (repo.json && repo.json.permissions) || null;
    const canWrite = perms && typeof perms.push === 'boolean' ? perms.push : null;
    return {
      ok: true,
      message: canWrite === null
        ? '凭据有效：可访问经验库仓库（只读检查，未克隆、未写入）'
        : `凭据有效：可访问经验库仓库（仓库权限${canWrite ? '可推送' : '只读'}，`
            + '按接口返回的 permissions 判定，未实际写入）',
      host: base, transport: 'http', identity,
      can_write: canWrite,
      // 与排障平台区分开：这里"测不出写权限"是缺字段，不是不涉及
      write_check: 'repo_permissions',
    };
  }
  if (repo.status === 404) {
    return {
      ok: false, code: 'FORBIDDEN',
      message: `token 有效，但无权访问经验库 ${strategy.repoPath.replace(/^\//, '')}`,
      host: base, identity,
    };
  }
  if (repo.status === 0) {
    return { ok: false, code: 'NETWORK', message: '经验库仓库探测超时', host: base, identity };
  }
  return {
    ok: false, code: 'HTTP_ERROR',
    message: `经验库仓库探测返回 HTTP ${repo.status}`, host: base, identity,
  };
}

/**
 * 若主机属于"只能走 HTTP 校验"的那一类，返回其校验结果；否则返回 null。
 * `getJson` 可注入，测试不依赖外网。
 */
/** 这个主机是否由"只读 HTTP 校验"负责（供列表接口标注可验证性） */
function isHttpOnlyHost(host) {
  const name = hostnameOf(host);
  return !!name && httpOnlyStrategies().some(s => s.hostname === name);
}

/**
 * 写权限怎么判定（供列表接口告诉前端"权限"一列该怎么显示）：
 *  - git_probe       ：常规 git 主机，靠 push 探测
 *  - repo_permissions：Gitea 经验库，读仓库元信息的 permissions.push
 *  - not_applicable  ：排障平台这类只读服务，没有写权限这个概念
 */
function writeCheckability(host) {
  const name = hostnameOf(host);
  if (!name) return 'git_probe';
  const s = httpOnlyStrategies().find(x => x.hostname === name);
  if (!s) return 'git_probe';
  return s.kind === 'gitea-experience' ? 'repo_permissions' : 'not_applicable';
}

async function verifyViaHttpProvider(host, secret, timeout, getJson = httpGetJson) {
  const name = hostnameOf(host);
  if (!name) return null;
  const strategy = httpOnlyStrategies().find(s => s.hostname === name);
  if (!strategy) return null;
  if (strategy.kind === 'troubleshoot') return verifyTroubleshoot(strategy, secret, timeout, getJson);
  if (strategy.kind === 'gitea-experience') return verifyGiteaExperience(strategy, secret, timeout, getJson);
  return null;
}

/** 把内部的身份探测结果压成对外字段（不给调用方看内部字段名）。 */
function identityOf(id) {
  if (!id || !id.ok) return null;
  return {
    provider: id.provider || null,
    username: id.user || null,
    name: id.name || null,
    email: id.email || null,
  };
}

/** 换一组候选路径重试：先按 note 里的来源仓库，再退回能读到的根。 */
async function retryWithCandidates(opts, tried) {
  const candidates = (opts.candidatePaths || []).filter(p => p && !tried.includes(p));
  for (const p of candidates.slice(0, 3)) {
    const r = await verifyCredential({ ...opts, probePath: p, hint: false, candidatePaths: [] });
    if (r.ok) return { ...r, probePath: p };
  }
  return null;
}

/**
 * 把常见的配置型坑直接说出来。
 *
 * 只按 git 的报错归类是不够的：mq.code.sangfor.org 的真实情况是
 * **80 端口能用、443 不通**，而页面上 `https://mq.code.sangfor.org`
 * 会一直等到超时，人只会看到"验证失败"。探测一次对端端口能把
 * "该换成 http://" 这种结论直接给出来，省掉一轮试错。
 *
 * @param {string} host  原始 host（可能带 scheme）
 * @param {string} code  失败分类
 * @returns {Promise<string>} 追加说明，没有可说的返回空串
 */
async function hintFor(host, code) {
  const raw = String(host || '').trim();
  if (!raw || code === 'PUBLIC') return '';
  if (!/^https?:\/\//i.test(raw)) return '';
  let u;
  try { u = new URL(raw); } catch (_) { return ''; }
  if (u.protocol !== 'https:') return '';
  const alt = await canConnect(u.hostname, 80);
  if (!alt) return '';
  return `该主机 443 不可达但 80 端口可连，请把地址写成 http://${u.hostname}`
    + `（或确认是否有 HTTPS 前置代理）。`;
}

/** 端口连通性探测（只建 TCP，不发任何数据），用于给出可操作的建议。 */
function canConnect(hostname, port, timeout = 3000) {
  return new Promise((resolve) => {
    if (!hostname) return resolve(false);
    // eslint-disable-next-line global-require
    const net = require('net');
    const sock = net.connect({ host: hostname, port });
    let settled = false;
    // 用完必须彻底释放：只 destroy 不 unref 会把事件循环挂住，
    // 让一个本来几秒就能返回的接口一直不响应。
    const done = (v) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch (_) { /* ignore */ }
      try { sock.unref(); } catch (_) { /* ignore */ }
      resolve(v);
    };
    sock.unref();
    sock.setTimeout(timeout);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

function defaultRunGit(args, opts) {
  // 动态 require，便于测试里 mock child_process
  // eslint-disable-next-line global-require
  const { execFile } = require('child_process');
  return new Promise((resolve) => {
    // 用 execFile 自带的 timeout：它会把子进程连同管道一起收掉。
    // 手写 spawn + kill('SIGKILL') 在这台机器上留下过不结束的句柄，
    // 表现为接口一直不返回——正是要修的这类"页面卡住"问题。
    execFile('git', args, {
      env: opts.env,
      // cwd 只有写权限探测用得上（要在空仓库里 commit），ls-remote 不需要
      cwd: opts.cwd,
      timeout: opts.timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 8 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      const out = String(stdout || '');
      let errText = String(stderr || '');
      if (err && err.killed) {
        // 带上 timed out 的字样，让 classify 判成 NETWORK，而不是 UNKNOWN
        errText += `\nfatal: connection timed out（校验超时 ${opts.timeout}ms）`;
        return resolve({ code: 124, stdout: out, stderr: errText });
      }
      if (err && typeof err.code === 'number') {
        return resolve({ code: err.code, stdout: out, stderr: errText });
      }
      if (err) {
        return resolve({ code: 127, stdout: out, stderr: `${errText}\n${err.message}` });
      }
      return resolve({ code: 0, stdout: out, stderr: errText });
    });
  });
}

// Gitea / GitLab 的裸主机根目录 ls-remote 会明确报 "not found"，
// 而凭据对某个公开仓库却可能是好的。凭证的 note 里通常记着来源仓库
// （如 `repo:https://host/group/proj`），用它当探测路径能把
// "凭据无效" 和 "根目录没有仓库" 分开。
// 仓库路径可能有多层（GitLab 的 group/subgroup/project 很常见，
// 如 `test/vtt/ftd/e-cloud`），所以必须抓**整条**路径，不能只取两段——
// 只取两段会得到 `/test/vtt`，那是个组而不是仓库，ls-remote 必然 404。
// 用 [\w.-] 限定字符集，避免把紧随其后的中文标点（如"；备用"）吞进路径。
// 贪婪抓完整条路径（非贪婪会让 `proj.git` 里的 `.git` 留在捕获组里），
// 再统一剥掉 `.git` 后缀。
const REPO_NOTE_RE = /https?:\/\/[^\s/]+\/([\w.-]+(?:\/[\w.-]+)+)(?=[\s；,，。)）]|$)/;

function stripGitSuffix(p) {
  return String(p || '').replace(/\.git$/i, '');
}

function repoPathFromNote(note) {
  const m = String(note || '').match(REPO_NOTE_RE);
  return m ? stripGitSuffix(`/${m[1]}`) : '';
}

/**
 * 给一条已存凭据选探测目标。
 *  - host 已带 scheme/path（如 https://host/group/proj）→ 直接用；
 *  - note 里记了来源仓库 → 取 /group/proj 作 probePath；
 *  - 否则退回主机根（仍能验网络与认证，只是 404 表示"根目录没有仓库"）。
 */
function probeTargetFor(cred) {
  const host = String((cred && cred.host) || '').trim();
  // host 自身已带子路径（如 https://h/group/repo）时，路径就是地址的一部分
  const ownPath = (() => {
    try {
      const u = new URL(host.includes('://') ? host : `https://${host}`);
      return (u.pathname || '').replace(/\/+$/, '');
    } catch (_) { return ''; }
  })();
  if (ownPath) return { host, probePath: '', candidatePaths: [] };
  const probePath = repoPathFromNote(cred && cred.note);
  // note 里可能记了多个仓库（如"日常 repo:A；备用 repo:B"），挨个试
  const candidatePaths = repoPathsFromNote(cred && cred.note).filter(p => p !== probePath);
  return { host, probePath, candidatePaths };
}

/** note 里出现的每个仓库路径（去重、保序）。 */
function repoPathsFromNote(note) {
  const text = String(note || '');
  const out = [];
  const re = new RegExp(REPO_NOTE_RE.source, 'g');
  let m;
  while ((m = re.exec(text)) !== null) {
    const p = stripGitSuffix(`/${m[1]}`);
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

module.exports = {
  verifyCredential, normalizeHost, redact, classify, describe,
  repoPathFromNote, repoPathsFromNote, probeTargetFor, anonymousEnv, hintFor, canConnect,
  isLoginRedirect, lookupIdentity, writeAskpass, defaultRunGit, DEFAULT_TIMEOUT,
  // 只读 HTTP 校验（排障平台 / Gitea 经验库），导出供测试注入 getJson
  verifyViaHttpProvider, verifyTroubleshoot, verifyGiteaExperience, httpOnlyStrategies,
  hostnameOf, isHttpOnlyHost, writeCheckability,
};
