'use strict';

/**
 * 深信服内部 GitLab API 客户端（多实例版）
 * 支持实例: hq (总部)、mq (民企)、cs (长沙)、bj (北京)、git (新GitLab)
 * Token 从 ~/.qianliu/config.json 读取
 */

const https       = require('https');
const http        = require('http');
const fs          = require('fs');
const path        = require('path');
const os          = require('os');
const { URL }     = require('url');
const { spawnSync } = require('child_process');

// ── 实例定义 ─────────────────────────────────────────────────
const INSTANCES = {
  code: { url: 'http://example.internal',       label: 'example.internal'  },
  mq:   { url: 'http://example.internal',    label: 'example.internal'  },
  cs:   { url: 'http://example.internal',  label: 'example.internal'  },
  bj:   { url: 'http://example.internal',   label: 'example.internal'  },
  git:  { url: 'https://example.internal',       label: 'example.internal' },
};

// 向后兼容：保留默认导出常量（指向总部）
const GITLAB_BASE_URL = INSTANCES.code.url;
const API_BASE        = `${GITLAB_BASE_URL}/api/v4`;

// ── 读取配置 ─────────────────────────────────────────────────
function loadConfig() {
  const configPath = path.join(os.homedir(), '.qianliu', 'config.json');
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (e) {
    throw new Error(`无法读取配置文件 ${configPath}: ${e.message}`);
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (e) {
    throw new Error(`配置文件 JSON 解析失败: ${e.message}`);
  }
  return cfg || {};
}

/**
 * 获取指定实例的 { url, token, label }
 * @param {string} [instanceKey='hq']
 *   支持以下格式：
 *   - 实例代号：hq / mq / cs / bj / git
 *   - 完整 URL：http://example.internal
 *   - 域名：example.internal
 *
 * Token 查找优先级（由高到低）：
 *   1. 顶层独立 key：{ "mq_gitlab": { "token": "<REDACTED>" } }
 *   2. 嵌套 instances：{ "gitlab": { "instances": { "mq": "..." } } }
 *   3. 顶层 token（仅 hq 向后兼容）：{ "gitlab": { "token": "<REDACTED>" } }
 */
function getInstanceConfig(instanceKey = 'code') {
  const input = (instanceKey || 'code').trim();

  // 尝试从 URL 或域名匹配实例
  let key;
  const hostname = input.replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  const byHost = Object.entries(INSTANCES).find(([, def]) => {
    return def.url.replace(/^https?:\/\//, '').toLowerCase() === hostname;
  });
  if (byHost) {
    key = byHost[0];
  } else if (INSTANCES[input]) {
    key = input;
  } else {
    throw new Error(
      `未知 GitLab 实例: "${input}"，可用实例：\n` +
      Object.entries(INSTANCES).map(([k, d]) => `  ${k} → ${d.url}`).join('\n')
    );
  }

  const def = INSTANCES[key];
  const fullCfg   = loadConfig();
  const gitlabCfg = fullCfg.gitlab || {};

  let token;
  // 优先级 1：顶层独立 key，如 mq_gitlab.token
  if (fullCfg[`${key}_gitlab`]?.token) {
    token = fullCfg[`${key}_gitlab`].token;
  // 优先级 2：gitlab.instances.{key}（旧格式，向后兼容）
  } else if (gitlabCfg.instances?.[key]) {
    token = gitlabCfg.instances[key];
  // 优先级 3：gitlab.token（仅 hq，向后兼容）
  } else if (key === 'code' && gitlabCfg.token) {
    token = gitlabCfg.token;
  }

  if (!token) {
    throw new Error(
      `实例 ${def.label} 未配置 Token。\n` +
      `请在 ~/.qianliu/config.json 中添加：\n` +
      `  "${key}_gitlab": { "token": "<REDACTED>" }`
    );
  }

  return { url: def.url, token, label: def.label, key };
}

// ── HTTP 请求封装 ────────────────────────────────────────────
function request(endpoint, queryParams = null, method = 'GET', body = null, instanceKey = 'code') {
  const { url: baseUrl, token } = getInstanceConfig(instanceKey);
  const apiBase = `${baseUrl}/api/v4`;

  return new Promise((resolve, reject) => {
    let fullUrl = endpoint.startsWith('http') ? endpoint : `${apiBase}/${endpoint}`;
    if (queryParams) {
      const qs = Object.entries(queryParams)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
      if (qs) fullUrl += (fullUrl.includes('?') ? '&' : '?') + qs;
    }

    const parsed  = new URL(fullUrl);
    const isHttps = parsed.protocol === 'https:';
    const lib     = isHttps ? https : http;
    const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;

    const options = {
      hostname: parsed.hostname,
      ...(parsed.port ? { port: Number(parsed.port) } : {}),
      path:     parsed.pathname + parsed.search,
      method,
      headers: {
        'PRIVATE-TOKEN': token,
        'Accept':        'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
      },
    };

    const req = lib.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode === 401) {
          const err = new Error(`认证失败（401）：请检查 ${instanceKey} 实例的 gitlab Token 是否有效`);
          err.statusCode = 401;
          return reject(err);
        }
        if (res.statusCode === 404) {
          const err = new Error(`资源不存在（404）：请检查 project_id 或 MR IID 是否正确`);
          err.statusCode = 404;
          return reject(err);
        }
        if (res.statusCode >= 400) {
          const err = new Error(`API Error (${res.statusCode}): ${text}`);
          err.statusCode = res.statusCode;
          return reject(err);
        }
        try {
          resolve(text ? JSON.parse(text) : {});
        } catch {
          resolve(text);
        }
      });
    });

    req.on('error', (e) => reject(new Error(`Network Error: ${e.message}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

// ── 项目 ID 编码（支持数字 ID 或 namespace/project 路径）────
function encodeProjectId(projectId) {
  return String(projectId).includes('/')
    ? encodeURIComponent(projectId)
    : String(projectId);
}

// ── API 函数 ─────────────────────────────────────────────────

/**
 * 列出项目的 Merge Request
 * @param {string|number} projectId  数字ID 或 "namespace/project" 路径
 * @param {object}        opts
 * @param {string}        [opts.instance='hq']      GitLab 实例: hq/mq/cs/bj
 * @param {string}        [opts.state='opened']     opened/closed/merged/all
 * @param {string}        [opts.authorUsername]     按作者用户名筛选
 * @param {number}        [opts.page=1]             页码
 * @param {number}        [opts.perPage=20]         每页数量（最大 100）
 * @param {string}        [opts.search]             按标题关键词搜索
 * @param {string}        [opts.targetBranch]       按目标分支筛选
 * @param {string}        [opts.sourceBranch]       按源分支筛选
 */
async function listMRs(projectId, opts = {}) {
  const { instance = 'code', state = 'opened', authorUsername, page = 1, perPage = 20, search, targetBranch, sourceBranch } = opts;
  const pid = encodeProjectId(projectId);
  const params = {
    state,
    page,
    per_page: perPage,
    ...(authorUsername  ? { author_username:  authorUsername  } : {}),
    ...(search          ? { search                             } : {}),
    ...(targetBranch    ? { target_branch:    targetBranch    } : {}),
    ...(sourceBranch    ? { source_branch:    sourceBranch    } : {}),
  };
  return request(`projects/${pid}/merge_requests`, params, 'GET', null, instance);
}

/**
 * 获取单个 Merge Request 详情
 * @param {string|number} projectId
 * @param {number}        mrIid     MR 在项目内的 IID（非全局 ID）
 * @param {string}        [instance='hq']
 */
async function getMR(projectId, mrIid, instance = 'code') {
  const pid = encodeProjectId(projectId);
  return request(`projects/${pid}/merge_requests/${mrIid}`, null, 'GET', null, instance);
}

/**
 * 获取 MR 的代码变更（diff）
 *
 * 兼容性：优先尝试 /diffs 端点（GitLab 11+ 引入），404 时回退 /changes（老版本如 10.x）。
 * /changes 端点返回 { changes: [...] } 对象，本函数统一返回 diff 项数组，
 * 与 /diffs 端点的原始返回结构保持一致，方便调用方使用。
 *
 * @param {string|number} projectId
 * @param {number}        mrIid
 * @param {string}        [instance='code']
 * @returns {Promise<Array>} diff 项数组
 */
async function getMRDiff(projectId, mrIid, instance = 'code') {
  const pid = encodeProjectId(projectId);
  try {
    return await request(`projects/${pid}/merge_requests/${mrIid}/diffs`, null, 'GET', null, instance);
  } catch (e) {
    if (e.statusCode !== 404) throw e;
    console.warn(`[getMRDiff] /diffs returned 404 on "${instance}" instance, falling back to /changes (legacy GitLab)`);
    try {
      const resp = await request(`projects/${pid}/merge_requests/${mrIid}/changes`, null, 'GET', null, instance);
      return Array.isArray(resp?.changes) ? resp.changes : [];
    } catch (e2) {
      // 双端点都失败时，抛出标注了端点信息的错误，便于排障
      const wrap = new Error(`getMRDiff failed: /diffs returned 404, /changes returned ${e2.statusCode || 'error'}: ${e2.message}`);
      wrap.statusCode = e2.statusCode;
      wrap.cause = e2;
      throw wrap;
    }
  }
}

/**
 * 获取 MR 的 commits 列表
 * @param {string|number} projectId
 * @param {number}        mrIid
 * @param {string}        [instance='hq']
 */
async function getMRCommits(projectId, mrIid, instance = 'code') {
  const pid = encodeProjectId(projectId);
  return request(`projects/${pid}/merge_requests/${mrIid}/commits`, null, 'GET', null, instance);
}

/**
 * 根据用户名查找 GitLab 内部用户 ID
 * @param {string|string[]} usernames  单个用户名或用户名数组
 * @param {string}          [instance='code']
 * @returns {Promise<number[]>}  GitLab 内部用户 ID 数组
 */
async function resolveUserIds(usernames, instance = 'code') {
  const names = Array.isArray(usernames) ? usernames : [usernames];
  const ids = [];
  for (const name of names) {
    // If name has a trailing numeric suffix (e.g. "陈烁78388" → "78388"), try that first
    const suffix = name.replace(/^\D+/, '');
    const tryFirst = (suffix && suffix !== name) ? suffix : name;
    const trySecond = (tryFirst !== name) ? name : null;

    let resolved = false;
    for (const attempt of [tryFirst, trySecond]) {
      if (attempt === null) continue;
      const users = await request('users', { username: attempt }, 'GET', null, instance);
      if (Array.isArray(users) && users.length > 0) {
        ids.push(users[0].id);
        resolved = true;
        break;
      }
    }
    if (!resolved) {
      throw new Error(`用户 "${name}" 在 ${instance} 实例上不存在`);
    }
  }
  return ids;
}

/**
 * 更新 Merge Request（指定合入人、审核人等）
 *
 * 合入人（assignee）：通过 API 设置，只能指定一个人
 * 审核人：在 MR 描述中追加 @工号 来指定（可多人）
 *
 * @param {string|number} projectId
 * @param {number}        mrIid     MR 在项目内的 IID
 * @param {object}        opts
 * @param {number|string} [opts.assignee]     合入人：用户名或 GitLab ID（单人）
 * @param {string|string[]} [opts.reviewers]  审核人工号列表：会追加到 MR 描述中 @工号
 * @param {string}        [opts.title]               新标题
 * @param {string}        [opts.description]         新描述（完全替换，不追加审核人）
 * @param {string[]}      [opts.labels]              标签列表
 * @param {string}        [opts.state_event]         状态变更：close / reopen / merge
 * @param {string}        [opts.instance='code']     GitLab 实例
 */
async function updateMR(projectId, mrIid, opts = {}) {
  const { instance = 'code', assignee, reviewers, title, description, labels, state_event } = opts;
  const pid = encodeProjectId(projectId);
  const body = {};

  if (title)        body.title = title;
  if (state_event)  body.state_event = state_event;
  if (labels)       body.labels = labels.join(',');

  // 处理 description：从已有审核人行提取审核人，与 reviewers 合并去重，排除合入人
  // 策略：尊重正文已有的审核人，只移除合入人自己的 @提及
  // 工号比对：assignee 可能是"名字+工号"格式（如"陈烁78388"），审核人写的是纯工号（如"78388"），取数字后缀比对
  const assigneeName = typeof assignee === 'string' ? assignee : null;
  const assigneeId = assigneeName ? (assigneeName.match(/\d+$/)?.[0] || assigneeName) : null;
  const extractReviewers = (text) => {
    const matches = text.match(/\n\n审核人：[^\n]*/g) || [];
    return matches.flatMap(m => {
      const content = m.replace(/\n\n审核人：/, '');
      return content.split(/\s+/).map(t => t.replace(/^@/, '')).filter(Boolean);
    });
  };
  const removeReviewerLine = (text) => text.replace(/\n\n审核人：[^\n]*/g, '');
  const buildReviewerLine = (names) => names.length > 0 ? `\n\n审核人：${names.map(n => `@${n}`).join(' ')}` : '';

  if (description !== undefined) {
    const existing = extractReviewers(description);
    const clean = removeReviewerLine(description);
    const incoming = reviewers !== undefined
      ? (Array.isArray(reviewers) ? reviewers : [reviewers])
      : [];
    const merged = [...new Set([...existing, ...incoming])].filter(r => {
      const rId = r.match(/\d+$/)?.[0] || r;
      return r !== assigneeName && rId !== assigneeId;
    });
    body.description = clean + buildReviewerLine(merged);
  } else if (reviewers !== undefined) {
    const mr = await getMR(projectId, mrIid, instance);
    const existing = extractReviewers(mr.description || '');
    const clean = removeReviewerLine(mr.description || '');
    const incoming = Array.isArray(reviewers) ? reviewers : [reviewers];
    const merged = [...new Set([...existing, ...incoming])].filter(r => r !== assigneeName);
    body.description = clean + buildReviewerLine(merged);
  }

  // 处理 assignee（合入人，单人）：支持用户名和 GitLab ID，兼容新旧版 GitLab
  if (assignee !== undefined) {
    let id;
    if (typeof assignee === 'number') {
      id = assignee;
    } else {
      const ids = await resolveUserIds(assignee, instance);
      id = ids[0];
    }
    body.assignee_ids = [id];
    body._assignee_id_fallback = id;
  }

  try {
    const raw = await request(`projects/${pid}/merge_requests/${mrIid}`, null, 'PUT', body, instance);
    return formatMR(raw);
  } catch (e) {
    // 旧版 GitLab 不支持 assignee_ids，回退到 assignee_id
    if (e.message.includes('assignee_ids') || (e.message.includes('400') && body.assignee_ids)) {
      const fallbackBody = { ...body };
      if (fallbackBody.assignee_ids !== undefined) {
        fallbackBody.assignee_id = fallbackBody._assignee_id_fallback;
        delete fallbackBody.assignee_ids;
      }
      delete fallbackBody._assignee_id_fallback;
      const raw = await request(`projects/${pid}/merge_requests/${mrIid}`, null, 'PUT', fallbackBody, instance);
      return formatMR(raw);
    }
    throw e;
  }
}

/**
 * 创建 Merge Request
 *
 * 合入人（assignee）：通过 API 设置，只能一个人
 * 审核人：在 MR 描述中追加 @工号 来指定（可多人）
 *
 * @param {string|number} projectId
 * @param {string}        sourceBranch
 * @param {string}        targetBranch
 * @param {string}        title
 * @param {string}        [description]
 * @param {string|number} [assignee]     合入人：用户名或 GitLab ID（单人）
 * @param {string|string[]} [reviewers]  审核人工号列表：追加到描述中 @工号
 * @param {string}        [instance='code']
 */
async function createMR(projectId, sourceBranch, targetBranch, title, description, assignee, reviewers, instance = 'code') {
  const pid  = encodeProjectId(projectId);

  // 构造描述：从已有审核人行提取审核人，与 reviewers 合并去重，排除合入人
  // 策略：尊重正文已有的审核人，只移除合入人自己的 @提及
  // 工号比对：assignee 可能是"名字+工号"格式，审核人写纯工号，取数字后缀比对
  const assigneeName = typeof assignee === 'string' ? assignee : null;
  const assigneeId = assigneeName ? (assigneeName.match(/\d+$/)?.[0] || assigneeName) : null;
  const existing = (description || '').match(/\n\n审核人：[^\n]*/g)
    ? (description || '').match(/\n\n审核人：[^\n]*/g).flatMap(m => {
        const content = m.replace(/\n\n审核人：/, '');
        return content.split(/\s+/).map(t => t.replace(/^@/, '')).filter(Boolean);
      })
    : [];
  let desc = (description || '').replace(/\n\n审核人：[^\n]*/g, '');
  const incoming = reviewers !== undefined
    ? (Array.isArray(reviewers) ? reviewers : [reviewers])
    : [];
  const merged = [...new Set([...existing, ...incoming])].filter(r => {
    const rId = r.match(/\d+$/)?.[0] || r;
    return r !== assigneeName && rId !== assigneeId;
  });
  if (merged.length > 0) {
    desc += `\n\n审核人：${merged.map(r => `@${r}`).join(' ')}`;
  }

  const body = {
    source_branch: sourceBranch,
    target_branch: targetBranch,
    title,
    ...(desc ? { description: desc } : {}),
  };

  // 处理 assignee（合入人）
  if (assignee !== undefined) {
    let id;
    if (typeof assignee === 'number') {
      id = assignee;
    } else {
      const ids = await resolveUserIds(assignee, instance);
      id = ids[0];
    }
    body.assignee_ids = [id];
    body._assignee_id_fallback = id;
  }

  try {
    const raw = await request(`projects/${pid}/merge_requests`, null, 'POST', body, instance);
    return formatMR(raw);
  } catch (e) {
    // 旧版 GitLab 创建 MR 时不支持 assignee_ids/assignee_id
    // 策略：先不带 assignee 创建 MR，再用 updateMR 补设
    if (e.message.includes('assignee_ids') || (e.message.includes('400') && body.assignee_ids)) {
      const createBody = { ...body };
      const fallbackId = createBody._assignee_id_fallback;
      delete createBody.assignee_ids;
      delete createBody._assignee_id_fallback;
      const raw = await request(`projects/${pid}/merge_requests`, null, 'POST', createBody, instance);
      const mr = formatMR(raw);
      // 创建成功后补设 assignee
      if (fallbackId !== undefined) {
        await updateMR(projectId, mr.iid, { assignee: fallbackId, instance });
      }
      return mr;
    }
    throw e;
  }
}

/**
 * 列出项目所有分支
 * @param {string|number} projectId
 * @param {string}        [instance='hq']
 */
async function listBranches(projectId, instance = 'code') {
  const pid = encodeProjectId(projectId);
  return request(`projects/${pid}/repository/branches`, { per_page: 100 }, 'GET', null, instance);
}

async function isBranchProtected(projectId, branchName, instance = 'code') {
  const branches = await listBranches(projectId, instance);
  const match = branches.find(b => b.name === branchName);
  if (!match) return { branch: branchName, protected: null, error: 'branch_not_found' };
  return { branch: branchName, protected: match.protected };
}

/**
 * 获取项目基本信息（clone URL、默认分支等）
 * @param {string|number} projectId
 * @param {string}        [instance='hq']
 */
async function getProjectInfo(projectId, instance = 'code') {
  const pid = encodeProjectId(projectId);
  return request(`projects/${pid}`, null, 'GET', null, instance);
}

/**
 * 比较两个分支/Tag/Commit 的差异
 * @param {string|number} projectId
 * @param {string}        from     基准（分支名 / tag / commit SHA）
 * @param {string}        to       目标（分支名 / tag / commit SHA）
 * @param {object}        opts
 * @param {boolean}       [opts.straight=false]  true=直接 diff，false=三路 diff
 * @param {string}        [opts.instance='hq']
 */
async function compareBranches(projectId, from, to, opts = {}) {
  const { instance = 'code', straight = false } = opts;
  const pid    = encodeProjectId(projectId);
  const params = { from, to, straight };
  return request(`projects/${pid}/repository/compare`, params, 'GET', null, instance);
}

/**
 * 克隆指定仓库的指定分支到本地目录
 * @param {string|number} projectId   数字ID 或 "namespace/project" 路径
 * @param {string}        branch      分支名（留空则使用默认分支）
 * @param {string}        targetDir   本地目标目录（绝对路径）
 * @param {object}        opts
 * @param {string}        [opts.instance='hq']        GitLab 实例: hq/mq/cs/bj
 * @param {boolean}       [opts.singleBranch=true]    只拉取指定分支
 * @param {number}        [opts.depth]                浅克隆深度
 */
async function cloneRepo(projectId, branch, targetDir, opts = {}) {
  const { instance = 'code', singleBranch = true, depth } = opts;
  const { token } = getInstanceConfig(instance);

  const pid     = encodeProjectId(projectId);
  const project = await request(`projects/${pid}`, null, 'GET', null, instance);

  const repoUrl   = project.http_url_to_repo;
  const authedUrl = repoUrl.replace(/^(https?:\/\/)/, `$1oauth2:${token}@`);
  const useBranch = branch || project.default_branch;

  const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

  function runGit(args, cwd) {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv });
    if (r.status !== 0) {
      const msg = (r.stderr || r.error?.message || '未知错误').replace(token, '***');
      throw new Error(msg);
    }
    return r.stdout.trim();
  }

  const gitDir         = path.join(targetDir, '.git');
  const isExistingRepo = fs.existsSync(gitDir);
  const dirExists      = fs.existsSync(targetDir);

  if (isExistingRepo) {
    try {
      const out = runGit(['pull', 'origin', useBranch], targetDir);
      return { action: 'pull', success: true, path: targetDir, branch: useBranch, project: project.name, output: out };
    } catch (e) {
      throw new Error(`git pull 失败: ${e.message}`);
    }
  }

  if (dirExists) {
    try {
      runGit(['init'],                                          targetDir);
      runGit(['remote', 'add', 'origin', authedUrl],           targetDir);
      runGit(['fetch', 'origin', useBranch],                   targetDir);
      runGit(['checkout', '-b', useBranch, 'FETCH_HEAD'],      targetDir);
      return { action: 'init+checkout', success: true, path: targetDir, branch: useBranch, project: project.name };
    } catch (e) {
      throw new Error(`初始化已有目录失败: ${e.message}`);
    }
  }

  const cloneArgs = ['clone', '--branch', useBranch];
  if (singleBranch !== false) cloneArgs.push('--single-branch');
  if (depth)                  cloneArgs.push('--depth', String(depth));
  cloneArgs.push(authedUrl, targetDir);

  const cloneResult = spawnSync('git', cloneArgs, { encoding: 'utf8', env: gitEnv });

  if (cloneResult.status !== 0) {
    const err = (cloneResult.stderr || cloneResult.error?.message || '未知错误')
      .replace(token, '***');
    throw new Error(`git clone 失败: ${err}`);
  }

  return {
    action:   'clone',
    success:  true,
    path:     targetDir,
    branch:   useBranch,
    project:  project.name,
    cloneUrl: project.http_url_to_repo,
  };
}

// ── 格式化输出 ───────────────────────────────────────────────

/**
 * 列出仓库提交记录
 * @param {string|number} projectId
 * @param {object}        opts
 * @param {string}        [opts.instance='hq']
 * @param {string}        [opts.branch]         分支/Tag/Commit，默认仓库默认分支
 * @param {number}        [opts.perPage=20]      每页数量（最大 100）
 * @param {number}        [opts.page=1]
 */
async function listCommits(projectId, opts = {}) {
  const { instance = 'code', branch, perPage = 20, page = 1 } = opts;
  const pid = encodeProjectId(projectId);
  const params = {
    per_page: perPage,
    page,
    ...(branch ? { ref_name: branch } : {}),
  };
  return request(`projects/${pid}/repository/commits`, params, 'GET', null, instance);
}

/**
 * 创建仓库文件
 * @param {string|number} projectId
 * @param {string}        filePath      文件路径，如 "src/foo.py"
 * @param {string}        content       文件内容
 * @param {string}        branch        目标分支
 * @param {string}        commitMessage 提交说明
 * @param {string}        [instance='hq']
 */
async function createFile(projectId, filePath, content, branch, commitMessage, instance = 'code') {
  const pid  = encodeProjectId(projectId);
  const fp   = encodeURIComponent(filePath);
  const body = { branch, content, commit_message: commitMessage };
  return request(`projects/${pid}/repository/files/${fp}`, null, 'POST', body, instance);
}

/**
 * 更新仓库文件
 * @param {string|number} projectId
 * @param {string}        filePath      文件路径
 * @param {string}        content       新内容
 * @param {string}        branch        目标分支
 * @param {string}        commitMessage 提交说明
 * @param {string}        [instance='hq']
 */
async function updateFile(projectId, filePath, content, branch, commitMessage, instance = 'code') {
  const pid  = encodeProjectId(projectId);
  const fp   = encodeURIComponent(filePath);
  const body = { branch, content, commit_message: commitMessage };
  return request(`projects/${pid}/repository/files/${fp}`, null, 'PUT', body, instance);
}

/**
 * 获取仓库文件内容
 * @param {string|number} projectId
 * @param {string}        filePath
 * @param {string}        [ref='HEAD']  分支/Tag/Commit
 * @param {string}        [instance='hq']
 */
async function getFile(projectId, filePath, ref = 'HEAD', instance = 'code') {
  const pid = encodeProjectId(projectId);
  const fp  = encodeURIComponent(filePath);
  const raw = await request(`projects/${pid}/repository/files/${fp}`, { ref }, 'GET', null, instance);
  return {
    file_path: raw.file_path,
    branch:    raw.ref,
    encoding:  raw.encoding,
    content:   raw.encoding === 'base64'
      ? Buffer.from(raw.content, 'base64').toString('utf8')
      : raw.content,
    size:      raw.size,
    commit_id: raw.last_commit_id,
  };
}

/**
 * 查询 MR 关联的问题信息（ticket status）
 * 步骤1：获取 MR 全局 id、iid、project_id
 * 步骤2：用 mr_id + iid + project_gid 查询 ticket_id
 * 步骤3：用 ticket_id 查询 ticket 状态
 * @param {string|number} projectId
 * @param {number}        mrIid     MR 在项目内的 IID
 * @param {string}        [instance='code']
 * @returns {{ mr: object, ticket_id: number, ticket: object }}
 */
async function getMRTicketStatus(projectId, mrIid, instance = 'code') {
  const { url: baseUrl } = getInstanceConfig(instance);

  // 步骤1：获取 MR 详情
  const mrRaw = await getMR(projectId, mrIid, instance);
  const mrId = mrRaw.id;
  const iid  = mrRaw.iid;
  const projectGid = mrRaw.project_id;

  // 步骤2：查询 ticket_id
  const ticketListUrl = `${baseUrl}/api/stack/review/tickets`;
  const ticketList = await request(ticketListUrl, {
    mr_id: mrId,
    iid: iid,
    project_gid: projectGid,
  }, 'GET', null, instance);

  const ticketId = Array.isArray(ticketList) && ticketList.length > 0
    ? ticketList[0].id
    : ticketList?.id ?? null;

  if (!ticketId) {
    return { mr: mrRaw, ticket_id: null, ticket: null };
  }

  // 步骤3：查询 ticket 状态
  const ticketUrl = `${baseUrl}/api/stack/review/tickets/${ticketId}/status`;
  const ticketRaw = await request(ticketUrl, null, 'GET', null, instance);

  return { mr: mrRaw, ticket_id: ticketId, ticket: ticketRaw };
}

/**
 * 获取 ticket 的问题列表
 * @param {number} ticketId
 * @param {object} [opts]
 * @param {number} [opts.page=1]
 * @param {number} [opts.perPage=10]
 * @param {string} [opts.instance='code']
 */
async function getTicketIssues(ticketId, opts = {}) {
  const { instance = 'code', page = 1, perPage = 10 } = opts;
  const { url: baseUrl } = getInstanceConfig(instance);
  const issuesUrl = `${baseUrl}/api/stack/review/tickets/${ticketId}/issues`;
  return request(issuesUrl, { page, per_page: perPage }, 'GET', null, instance);
}

/**
 * 查询 MR 关联的问题列表（便捷方法：自动获取 ticket_id → 查问题列表）
 * @param {string|number} projectId
 * @param {number}        mrIid
 * @param {object}        [opts]
 * @param {number}        [opts.page=1]
 * @param {number}        [opts.perPage=10]
 * @param {string}        [opts.instance='code']
 */
async function getMRTicketIssues(projectId, mrIid, opts = {}) {
  const { instance } = opts;
  const statusResult = await getMRTicketStatus(projectId, mrIid, instance);
  if (!statusResult.ticket_id) {
    return { mr: statusResult.mr, ticket_id: null, issues: null };
  }
  const issues = await getTicketIssues(statusResult.ticket_id, opts);
  return { mr: statusResult.mr, ticket_id: statusResult.ticket_id, issues };
}

/**
 * 创建评审问题
 * @param {object} opts
 * @param {string} opts.body         — 问题内容
 * @param {string} opts.committer    — 代码作者（需修复人，gitlab_username）
 * @param {string} opts.reviewer     — 本次操作的操作人（gitlab_username）
 * @param {number} opts.ticket_id    — ticket ID
 * @param {number} opts.project_id   — 项目 ID
 * @param {number[]} opts.types      — 问题类型 ID 数组
 * @param {boolean} [opts.is_ai_help=false]
 * @param {*} [opts.position=null]
 * @param {number} [opts.parent_id=null]  — 父问题 ID，用于回复已有问题
 * @param {string} [opts.instance='code']
 */
async function createTicketIssue(opts = {}) {
  const { instance = 'code', body, committer, reviewer, ticket_id, project_id, types, is_ai_help = false, position = null, parent_id = null } = opts;
  const { url: baseUrl } = getInstanceConfig(instance);

  // 自动从 ticket 解析 review system 的 project_id（与 GitLab project_id 不同）
  let reviewProjectId = project_id;
  if (ticket_id) {
    try {
      const ticketUrl = `${baseUrl}/api/stack/review/tickets/${ticket_id}`;
      const ticket = await request(ticketUrl, null, 'GET', null, instance);
      if (ticket && ticket.project && ticket.project.id) {
        reviewProjectId = ticket.project.id;
      }
    } catch (_) {
      // ticket 查询失败时使用传入的 project_id
    }
  }

  const issuesUrl = `${baseUrl}/api/stack/review/issues`;
  const payload = { body, committer, is_ai_help, project_id: reviewProjectId, reviewer, ticket_id };
  if (types && types.length > 0) payload.types = types;
  if (position !== null && position !== undefined) payload.position = position;
  if (parent_id) payload.parent_id = parent_id;
  return request(issuesUrl, null, 'POST', payload, instance);
}

/**
 * 标记问题为已解决
 * @param {number} issueId
 * @param {string} reviewer  解决人（把问题标记为已解决的人，页面显示为"修复人"；gitlab_username）
 * @param {object} [opts]
 * @param {string} [opts.instance='code']
 */
async function resolveTicketIssue(issueId, reviewer, opts = {}) {
  const { instance = 'code' } = opts;
  const { url: baseUrl } = getInstanceConfig(instance);
  const resolveUrl = `${baseUrl}/api/stack/review/issues/${issueId}/resolve/${reviewer}`;
  return request(resolveUrl, null, 'POST', null, instance);
}

/**
 * 合入 Merge Request
 *
 * ⚠️ 高危操作：合入后不可撤销。调用前必须满足以下全部条件：
 *   1. 用户显式要求合入（不是 Agent 自行决定）
 *   2. MR 状态为 opened 且 merge_status 为 can_be_merged
 *   3. 已向用户二次确认（必须展示完整改动内容和概要，让用户看到具体改了什么，再由用户明确同意）
 *
 * @param {string|number} projectId
 * @param {number}        mrIid     MR 在项目内的 IID
 * @param {object}        [opts]
 * @param {boolean}       [opts.should_remove_source_branch]  合入后删除源分支
 * @param {string}        [opts.instance='code']
 */
async function acceptMR(projectId, mrIid, opts = {}) {
  const { instance = 'code', should_remove_source_branch } = opts;
  const pid = encodeProjectId(projectId);
  const body = {};
  if (should_remove_source_branch !== undefined) {
    body.should_remove_source_branch = should_remove_source_branch;
  }
  const raw = await request(`projects/${pid}/merge_requests/${mrIid}/merge`, null, 'PUT', body, instance);
  return formatMR(raw);
}

/**
 * 获取评审问题类型列表
 * @param {number} project_id
 * @param {object} [opts]
 * @param {boolean} [opts.inherit=true]  是否继承父级类型
 * @param {string} [opts.instance='code']
 */
async function getReviewTypes(project_id, opts = {}) {
  const { instance = 'code', inherit = true } = opts;
  const { url: baseUrl } = getInstanceConfig(instance);
  const typesUrl = `${baseUrl}/api/stack/review/types`;
  return request(typesUrl, { project_id, inherit }, 'GET', null, instance);
}

// ── 格式化输出 ───────────────────────────────────────────────

function formatMR(raw) {
  // 兼容旧版 GitLab（assignee 单数）和新版（assignees 复数）
  const assigneeList = raw.assignees || (raw.assignee ? [raw.assignee] : []);
  const reviewerList = raw.reviewers || [];
  return {
    iid:           raw.iid,
    title:         raw.title || '[无标题]',
    state:         raw.state || '',
    author:        raw.author?.name || raw.author?.username || '',
    assignees:     assigneeList.map(a => a.name || a.username),
    reviewers:     reviewerList.map(r => r.name || r.username),
    source_branch: raw.source_branch || '',
    target_branch: raw.target_branch || '',
    created_at:    raw.created_at || '',
    updated_at:    raw.updated_at || '',
    merge_status:  raw.merge_status || '',
    labels:        raw.labels || [],
    description:   raw.description || '',
    url:           raw.web_url || '',
  };
}

/**
 * 格式化 ticket 问题列表，状态转中文
 */
const STATUS_MAP = { opened: '未解决', resolved: '已解决', rejected: '已拒绝', closed: '已关闭' };

function formatTicketIssues(raw) {
  const list = Array.isArray(raw) ? raw : [raw];
  return {
    total: list.length,
    list: list.map(item => ({
      id:         item.id,
      body:       item.body || '',
      state:      STATUS_MAP[item.state] || item.state,
      state_raw:  item.state,
      types:      (item.types || []).map(t => t.label).join('、'),
      committer:  item.committer?.gitlab_username || '',
      reviewer:   item.reviewer?.gitlab_username || '',
      created_at: item.created_at || '',
      updated_at: item.updated_at || '',
    })),
  };
}

function formatCompare(raw, from, to) {
  const diffs   = raw.diffs   || [];
  const commits = raw.commits || [];

  const summary = diffs.map(d => ({
    file:      d.new_path || d.old_path,
    status:    d.new_file ? 'added' : d.deleted_file ? 'deleted' : d.renamed_file ? 'renamed' : 'modified',
    additions: (d.diff.match(/^\+/gm) || []).length - 1,
    deletions: (d.diff.match(/^-/gm)  || []).length - 1,
    diff:      d.diff,
  }));

  return {
    from,
    to,
    commit_count: commits.length,
    file_count:   diffs.length,
    commits: commits.map(c => ({
      sha:     c.short_id || c.id?.slice(0, 8),
      message: c.title || c.message?.split('\n')[0],
      author:  c.author_name,
      date:    c.authored_date,
    })),
    files: summary,
  };
}

module.exports = {
  INSTANCES,
  GITLAB_BASE_URL,
  API_BASE,
  getInstanceConfig,
  request,
  listMRs,
  getMR,
  getMRDiff,
  getMRCommits,
  createMR,
  updateMR,
  resolveUserIds,
  listBranches,
  isBranchProtected,
  listCommits,
  compareBranches,
  createFile,
  updateFile,
  getFile,
  formatCompare,
  formatMR,
  formatTicketIssues,
  getProjectInfo,
  cloneRepo,
  getMRTicketStatus,
  getTicketIssues,
  getMRTicketIssues,
  createTicketIssue,
  resolveTicketIssue,
  getReviewTypes,
  acceptMR,
};
