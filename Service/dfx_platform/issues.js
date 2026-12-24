/**
 * 问题管理（GitLab issue 同步 / 团队聚合 / 设置）
 *
 * 迁移自生产环境 Service/dfx_platform/env.js 的 issue 子系统：
 *  - GitLab 仓库 issue 同步入平台（gitlab_issues 表）
 *  - 团队 issue 聚合查询（仅本团队成员）
 *  - 问题管理设置：人员 / 仓库 / 责任田（存 config 表，首次用 YAML 默认 bootstrap）
 *
 * 数据来源：config/gitlab.yaml（issue_repos）+ gitlab_issues + config 表。
 * 口径：问题管理仅 HCI&SCP 产品可用（内部产品 code 为 hci）。
 */
const https = require('https');
const http = require('http');
const config = require('../../config');
const logger = require('../utils/logger');
const log = logger.createLogger('issues');
const platformDb = require('../export_service/platform_db');
const credentialStore = require('./credential_store');
const issueSettingsStore = require('./issue_settings_store');

const ISSUE_PRODUCT_CODE = 'hci';
const ISSUE_PRODUCT_ERROR = '问题管理仅支持 HCI&SCP 产品';
const ISSUES_PER_PAGE = 100;
const ISSUES_MAX_PAGES = 200; // 单仓库/单作者最多 2 万条，防止异常数据把同步拖死
const TEAM_ISSUES_CACHE_TTL = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 5000;

let externalService = null;
let teamIssuesCache = { data: null, ts: 0 };
let settingsReady = false;

// ==================== 基础工具 ====================

function _sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 小并发执行，避免同时打几十个 GitLab 请求触发限流
async function _mapLimit(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, list.length));
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  }));
  return out;
}

// GitLab 限流时退避重试；其它状态原样返回给调用方判断
async function _requestIssuesPage(url, options, repoName) {
  let result = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    result = await externalService.gitlab.makeRequest(url, options);
    if (result.statusCode !== 429) return result;
    const wait = 2000 * (attempt + 1);
    log.warn(`[Team Issues] 仓库 ${repoName} 触发限流(429)，${wait}ms 后重试 (${attempt + 1}/4)`);
    await _sleep(wait);
  }
  return result;
}

// 这个 GitLab 版本不支持 author_username（传了也会返回全量），只能按 author_id 过滤。
// 把某域名下的用户列表拉一次，得到 username -> id 映射。
async function _loadHostUserIds(baseUrl, token, hostLabel) {
  if (!baseUrl) return null;
  const options = { method: 'GET', headers: {} };
  if (token) options.headers['Private-Token'] = token;
  const map = new Map();
  for (let page = 1; page <= 50; page++) {
    const result = await _requestIssuesPage(
      `${baseUrl}/api/v4/users?per_page=100&page=${page}`, options, `${hostLabel} 用户列表`);
    if (result.statusCode !== 200) {
      log.warn(`[Team Issues] 拉取 ${hostLabel} 用户列表失败 ${result.statusCode}，该域名回退全量翻页`);
      return null;
    }
    const arr = Array.isArray(result.data) ? result.data : [];
    arr.forEach(u => { if (u && u.username) map.set(String(u.username), u.id); });
    if (arr.length < 100) break;
  }
  return map;
}

// 拉取单个仓库的 issue 列表（复用 gitlab.makeRequest，已支持重定向）。
// opts.authorIds 有值时只按这些 GitLab 用户 id 拉取（团队模式），否则全量翻页。
async function _fetchRepoIssues(repoConfig, token, opts = {}) {
  const { name, project } = repoConfig;
  if (!project) return [];

  let baseUrl, projectPath;
  if (project.startsWith('http://') || project.startsWith('https://')) {
    const urlObj = new URL(project);
    baseUrl = `${urlObj.protocol}//${urlObj.host}`;
    projectPath = urlObj.pathname.replace(/^\//, '').replace(/\/$/, '');
  } else {
    baseUrl = config.loadGitlabConfig().gitlab?.base_url || '';
    projectPath = project;
  }

  const encoded = encodeURIComponent(projectPath);
  const options = { method: 'GET', headers: {} };
  if (token) options.headers['Private-Token'] = token;

  const authorIds = Array.isArray(opts.authorIds) ? opts.authorIds.filter(Boolean) : [];
  const collected = new Map();
  let skipped = '';

  const fetchPages = async (authorId) => {
    for (let page = 1; page <= ISSUES_MAX_PAGES; page++) {
      const authorParam = authorId ? `&author_id=${encodeURIComponent(authorId)}` : '';
      const url = `${baseUrl}/api/v4/projects/${encoded}/issues?per_page=${ISSUES_PER_PAGE}`
        + `&scope=all&order_by=created_at&sort=desc${authorParam}&page=${page}`;
      const result = await _requestIssuesPage(url, options, name);
      if (result.statusCode === 401) { skipped = '需要Token认证'; return; }
      if (result.statusCode === 404) { skipped = '不存在或无权访问'; return; }
      if (result.statusCode !== 200) { skipped = `返回 ${result.statusCode}`; return; }
      const arr = Array.isArray(result.data) ? result.data : [];
      arr.forEach(issue => collected.set(issue.iid, issue));
      if (arr.length < ISSUES_PER_PAGE) return;
    }
    log.warn(`[Team Issues] 仓库 ${name} 达到最大页数 ${ISSUES_MAX_PAGES}，可能未拉全`);
  };

  try {
    if (authorIds.length) {
      for (const id of authorIds) {
        await fetchPages(id);
        if (skipped) break;
      }
    } else {
      await fetchPages('');
    }
    if (skipped) {
      log.warn(`[Team Issues] 仓库 ${name} ${skipped}，跳过`);
      return [];
    }
    return Array.from(collected.values()).map(issue => ({
      iid: issue.iid,
      title: issue.title,
      description: issue.description || '',
      state: issue.state,
      author: issue.author?.username || '未知',
      author_name: issue.author?.name || issue.author?.username || '未知',
      created_at: issue.created_at,
      web_url: issue.web_url,
      labels: issue.labels || [],
      repo_name: name,
      repo_project: project
    }));
  } catch (e) {
    log.error(`[Team Issues] 拉取仓库 ${name} 失败:`, e.message);
    return [];
  }
}

/**
 * 请求人工号（用于按人取凭据）。
 * 取不到就返回 null，此时只能用平台共享凭据——不影响同步，只是身份没那么精确。
 */
function actorIdOf(req) {
  try {
    const { getCurrentUser } = require('../api_server/modules/auth');
    const u = getCurrentUser(req);
    if (!u) return null;
    const id = u.userid || u.name || u.username;
    return id != null ? String(id) : null;
  } catch (_) {
    return null;
  }
}

// ==================== token 解析 ====================

/**
 * 取一批仓库各自可用的 token。
 *
 * 优先级：
 *   1. 显式传入的 tokensByDomain（x-gitlab-tokens header / cookie 路径，兼容保留）；
 *   2. 服务端凭据表 ops_credential（个人 > 平台共享）；
 *   3. yaml 里 repo.token（最老的写法）。
 */
async function _resolveRepoTokens(repos, tokensByDomain, ownerId) {
  const map = new Map();
  for (const repo of repos) {
    let url;
    try { url = new URL(repo.project); } catch (_) { url = null; }
    const domain = url ? url.hostname : null;
    const domainWithScheme = url ? `${url.protocol}//${url.host}` : null;
    if (domain && tokensByDomain[domain]) { map.set(repo, tokensByDomain[domain]); continue; }
    if (domainWithScheme && tokensByDomain[domainWithScheme]) { map.set(repo, tokensByDomain[domainWithScheme]); continue; }
    if (tokensByDomain[repo.project]) { map.set(repo, tokensByDomain[repo.project]); continue; }
    let found = false;
    for (const d of [domainWithScheme, domain].filter(Boolean)) {
      try {
        const cred = await credentialStore.find(d, { provider: 'gitlab', ownerId });
        if (cred && cred.secret) { map.set(repo, cred.secret); found = true; break; }
      } catch (e) {
        log.warn(`[Team Issues] 查凭据表失败 domain=${d}: ${e.message}`);
      }
    }
    if (found) continue;
    map.set(repo, repo.token || '');
  }
  return map;
}

// ==================== 同步 ====================

/**
 * 拉所有 issue_repos 仓库写入数据库，返回 upsert 的条数和团队 issue 列表。
 * @param {Object} tokensByDomain - {domain: token}（可选），未提供走服务端凭据表 / yaml repo.token
 * @param {string|null} ownerId - 当前请求人的工号（用于按人取凭据）
 */
async function _syncAllReposToDb(tokensByDomain = {}, ownerId = null) {
  const gitlabConfig = config.loadGitlabConfig();
  const repos = gitlabConfig.issue_repos || [];
  if (repos.length === 0) {
    return { total: 0, teamCount: 0, upsertCount: 0, repos: 0 };
  }

  const tokenMap = await _resolveRepoTokens(repos, tokensByDomain || {}, ownerId || null);
  const domains = [...new Set(repos.map(r => {
    try { return new URL(r.project).hostname; } catch (_) { return '(不可解析)'; }
  }))];
  log.info(`[Team Issues] 同步开始：${repos.length} 个仓库，域名: ${domains.join(', ')}`);

  // 团队模式：每个仓库域名下，团队所有人都能解析出 GitLab 用户名时按作者拉取，
  // 仓库里的其他 issue 不再入库；该域名下有成员缺用户名就回退全量翻页，避免漏人。
  const team = config.loadTeamConfig().team || [];
  let hostAuthorMap = new Map();
  try {
    hostAuthorMap = await platformDb.getGitlabAuthorHostMap();
  } catch (e) {
    log.warn('[Team Issues] 读取作者-域名映射失败，按全量翻页:', e.message);
  }

  const repoHost = (project) => {
    try { const u = new URL(project); return `${u.protocol}//${u.host}`; } catch (_) { return ''; }
  };
  const repoOpts = new Map();
  let authorModeRepos = 0;
  // 默认全量翻页：按作者拉取时每个作者至少 1 次请求，16 人 × 10 仓库就是
  // 160+ 次基础请求，比 1000 条 issue 的 10 次翻页更容易被 429 限流。
  // 需要优先减少入库数据量时，在 gitlab.yaml 配 issue_sync.by_author: true。
  const syncCfg = config.loadGitlabConfig().issue_sync || {};
  const preferByAuthor = syncCfg.by_author === true;
  const hostUserMaps = new Map(); // host -> Map(username -> userId)，按作者模式才拉
  if (preferByAuthor) {
    const hostToken = new Map();
    repos.forEach(r => {
      const h = repoHost(r.project);
      if (h && !hostToken.has(h)) hostToken.set(h, tokenMap.get(r) || '');
    });
    for (const [h, t] of hostToken) {
      hostUserMaps.set(h, await _loadHostUserIds(h, t, h));
    }
  }
  repos.forEach(repo => {
    if (!preferByAuthor) {
      repoOpts.set(repo, {});
      return;
    }
    const host = repoHost(repo.project);
    const hmap = hostAuthorMap.get(host) || new Map();
    const userMap = hostUserMaps.get(host);
    const ids = [];
    const missing = [];
    team.forEach(m => {
      const explicit = String(m.gitlab_username || '').trim();
      const hit = hmap.get(`${m.name || ''}${m.code || ''}`) || hmap.get(String(m.name || ''));
      const username = explicit || (hit && hit.author) || '';
      const uid = username && userMap ? userMap.get(username) : null;
      if (uid) ids.push(uid);
      else missing.push(`${m.name || ''}${m.code || ''}${username ? `(${username})` : ''}`);
    });
    if (team.length && missing.length === 0) {
      repoOpts.set(repo, { authorIds: [...new Set(ids)] });
      authorModeRepos++;
    } else {
      repoOpts.set(repo, {});
      if (team.length) {
        const miss = missing.slice(0, 6).join(',');
        log.info(`[Team Issues] 仓库 ${repo.name} 走全量翻页（${missing.length} 人缺 ${host} 用户 id${miss ? '：' + miss : ''}）`);
      }
    }
  });
  log.info(`[Team Issues] 拉取模式: ${preferByAuthor
    ? `${authorModeRepos}/${repos.length} 个仓库按作者，其余全量翻页`
    : '全量翻页（可在 gitlab.yaml 配 issue_sync.by_author: true 切换）'}`);

  // 并发控制在 3 个仓库，配合 429 退避，避免一股脑请求被 GitLab 限流
  const results = await _mapLimit(repos, 3, repo =>
    _fetchRepoIssues(repo, tokenMap.get(repo) || '', repoOpts.get(repo) || {}));

  const seenIssue = new Set();
  const allIssues = [];
  results.flat().forEach(it => {
    const key = `${it.repo_project}#${it.iid}`;
    if (seenIssue.has(key)) return;
    seenIssue.add(key);
    allIssues.push(it);
  });

  // 写入数据库
  let upsertCount = 0;
  try {
    upsertCount = await platformDb.upsertGitlabIssues(allIssues);
    log.info(`[Team Issues] 写入数据库 ${upsertCount} 条 issue`);
  } catch (e) {
    log.error('[Team Issues] 写入数据库失败:', e.message);
    throw e;
  }

  // 仓库改名后旧 repo_name 的行不会被 (repo_name, iid) 唯一键覆盖，
  // 只清理本次确实拉到数据的仓库，避免拉取失败时误删。
  const projectToNames = new Map();
  const nameToProjects = new Map();
  const addPair = (map, key, value) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
  };
  allIssues.forEach(it => {
    addPair(projectToNames, it.repo_project, it.repo_name);
    addPair(nameToProjects, it.repo_name, it.repo_project);
  });
  let staleRemoved = 0;
  for (const [project, names] of projectToNames) {
    if (names.size !== 1) continue;
    const name = [...names][0];
    try {
      staleRemoved += await platformDb.deleteGitlabIssuesByOtherRepoName(project, name);
      if (nameToProjects.get(name).size === 1) {
        staleRemoved += await platformDb.deleteGitlabIssuesByOtherRepoProject(name, project);
      }
    } catch (e) {
      log.warn(`[Team Issues] 清理旧仓库数据失败 ${project}: ${e.message}`);
    }
  }
  if (staleRemoved > 0) log.info(`[Team Issues] 清理仓库改名遗留 ${staleRemoved} 条`);

  // 团队过滤
  const teamConfig = config.loadTeamMembersConfig();
  const members = Array.isArray(teamConfig.team_members) ? teamConfig.team_members : [];
  const memberSet = new Set(members);
  const teamIssues = members.length > 0
    ? allIssues.filter(i => memberSet.has(i.author) || memberSet.has(i.author_name))
    : [];

  log.info(`[Team Issues] 同步完成，总 ${allIssues.length} 条，团队 ${teamIssues.length} 条`);

  return { total: allIssues.length, teamCount: teamIssues.length, upsertCount, repos: repos.length };
}

function tokensFromRequest(req) {
  const tokensByDomain = {};
  const tokensHeader = req.headers['x-gitlab-tokens'];
  if (tokensHeader) {
    try { Object.assign(tokensByDomain, JSON.parse(tokensHeader)); } catch (e) {
      log.warn('[Team Issues] x-gitlab-tokens header 解析失败:', e.message);
    }
  }
  try {
    if (req.cookies?.gitlab_tokens) {
      Object.assign(tokensByDomain, JSON.parse(req.cookies.gitlab_tokens));
    }
  } catch (e) {
    log.warn('[Team Issues] gitlab_tokens cookie 解析失败:', e.message);
  }
  return tokensByDomain;
}

// ==================== 设置校验 ====================

const SETTING_CODE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SETTING_USERNAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;

function normalizeIssueSettingsMembers(input) {
  const arr = Array.isArray(input) ? input : [];
  if (arr.length > 300) return { error: '人员数量过多（最多 300）' };
  const seen = new Set();
  const members = [];
  for (const raw of arr) {
    const code = String(raw && raw.code != null ? raw.code : '').trim();
    const name = String(raw && raw.name != null ? raw.name : '').trim();
    const username = String(raw && raw.gitlab_username != null ? raw.gitlab_username : '').trim();
    if (!code && !name) continue; // 空行忽略
    if (!code || !name) return { error: '人员的姓名和工号都必须填写' };
    if (!SETTING_CODE_RE.test(code)) return { error: `工号格式不正确: ${code}` };
    if (name.length > 32) return { error: `姓名过长: ${name}` };
    if (username && !SETTING_USERNAME_RE.test(username)) return { error: `GitLab 用户名格式不正确: ${username}` };
    if (seen.has(code)) return { error: `工号重复: ${code}` };
    seen.add(code);
    members.push(username ? { code, name, gitlab_username: username } : { code, name });
  }
  if (!members.length) return { error: '至少保留一名人员' };
  return { members };
}

function normalizeIssueSettingsRepos(input) {
  const arr = Array.isArray(input) ? input : [];
  if (arr.length > 100) return { error: '仓库数量过多（最多 100）' };
  const seen = new Set();
  const repos = [];
  for (const raw of arr) {
    const name = String(raw && raw.name != null ? raw.name : '').trim();
    const project = String(raw && raw.project != null ? raw.project : '').trim().replace(/\/+$/, '');
    const description = String(raw && raw.description != null ? raw.description : '').trim();
    const original = String(raw && raw.original_project != null ? raw.original_project : '').trim().replace(/\/+$/, '');
    if (!name && !project) continue;
    if (!name || !project) return { error: '仓库名称和项目地址都必须填写' };
    if (name.length > 64) return { error: `仓库名称过长: ${name}` };
    let url;
    try { url = new URL(project); } catch (_) { return { error: `项目地址不合法: ${project}` }; }
    if (!/^https?:$/.test(url.protocol) || !url.hostname) {
      return { error: `项目地址必须是 http(s): ${project}` };
    }
    if (url.pathname.split('/').filter(Boolean).length < 2) {
      return { error: `项目地址需要包含命名空间和仓库名: ${project}` };
    }
    if (description.length > 200) return { error: `仓库描述过长: ${name}` };
    const key = project.toLowerCase();
    if (seen.has(key)) return { error: `项目地址重复: ${project}` };
    seen.add(key);
    repos.push({ name, project, description, original_project: original || project });
  }
  if (!repos.length) return { error: '至少保留一个仓库' };
  return { repos };
}

/**
 * 仓库地址以 /issues 结尾时做一次存在性校验。
 *
 * 不能一律去掉：仓库本身可能就叫 issues（如 sddc/issues）。
 * 因此只在「原路径 404 且父路径存在」时判定为填错，并给出正确地址。
 * 取不到凭据、网络异常一律 fail-open（不阻断保存）。
 */
async function validateIssueRepoProjects(repos, ownerId) {
  const clientOf = base => (base.startsWith('https') ? https : http);
  for (const r of repos) {
    let url;
    try { url = new URL(r.project); } catch (_) { continue; }
    const path = url.pathname.replace(/^\/+|\/+$/g, '');
    if (!/(?:\/-\/issues|\/issues)$/i.test(path)) continue;
    const parent = path.replace(/(?:\/-\/issues|\/issues)$/i, '');
    if (!parent) continue;

    const tokens = [];
    for (const owner of [ownerId, '']) {
      try {
        const cred = await credentialStore.find(url.origin, {
          provider: 'gitlab', ownerId: owner || undefined,
        });
        if (cred && cred.secret && !tokens.includes(cred.secret)) tokens.push(cred.secret);
      } catch (_) { /* 凭据未初始化/查询失败：跳过 */ }
    }
    if (!tokens.length) continue;

    const statusOf = (p, token) => new Promise((resolve) => {
      const req = clientOf(url.origin).request(
        `${url.origin}/api/v4/projects/${encodeURIComponent(p)}`,
        { method: 'GET', headers: { 'Private-Token': token } },
        (resp) => { resp.resume(); resolve(resp.statusCode); }
      );
      req.on('error', () => resolve(0));
      req.setTimeout(REQUEST_TIMEOUT_MS, () => { req.destroy(); resolve(0); });
      req.end();
    });

    let exactOk = false;
    let parentOk = false;
    for (const token of tokens) {
      if (await statusOf(path, token) === 200) { exactOk = true; break; }
      if (await statusOf(parent, token) === 200) parentOk = true;
    }
    if (exactOk) continue;
    if (parentOk) {
      return `仓库「${r.name}」地址疑似 issue 列表页：${r.project}；请改为 ${url.origin}/${parent}`;
    }
  }
  return null;
}

/**
 * 责任田：团队 + 负责人 + 可选仓库 + 匹配标签。
 * @param {Array} input
 * @param {Set<string>} [allowedProjects] 允许的仓库 project 集合；不传则跳过仓库校验
 * @param {Map<string,string>} [renameMap] original_project -> 新 project，改名后仍指向同一行
 */
function normalizeIssueSettingsResponsibility(input, allowedProjects, renameMap) {
  const arr = Array.isArray(input) ? input : [];
  if (arr.length > 200) return { error: '责任田数量过多（最多 200）' };
  const seen = new Set();
  const responsibility = [];
  for (const raw of arr) {
    const l1 = String(raw && raw.l1 != null ? raw.l1 : '').trim();
    const l2 = String(raw && raw.l2 != null ? raw.l2 : '').trim();
    const owner = String(raw && raw.owner != null ? raw.owner : '').trim();
    let repo = String(raw && raw.repo != null ? raw.repo : '').trim().replace(/\/+$/, '');
    const tags = [];
    const tagSeen = new Set();
    for (const item of (Array.isArray(raw && raw.tags) ? raw.tags : [])) {
      const tag = String(item == null ? '' : item).trim();
      if (!tag) continue;
      if (tag.length > 32) return { error: `责任田标签过长: ${tag}` };
      const tagKey = tag.toLowerCase();
      if (tagSeen.has(tagKey)) continue;
      tagSeen.add(tagKey);
      tags.push(tag);
    }
    if (!l1 && !l2 && !owner && !repo && !tags.length) continue;
    if (!l1 || !l2) return { error: '责任田的一级、二级团队都必须填写' };
    if (l1.length > 32) return { error: `一级团队名称过长: ${l1}` };
    if (l2.length > 64) return { error: `二级团队名称过长: ${l2}` };
    if (owner.length > 64) return { error: `责任人过长: ${owner}` };
    if (repo && renameMap && renameMap.has(repo)) repo = renameMap.get(repo);
    if (repo && allowedProjects && !allowedProjects.has(repo)) {
      return { error: `责任田仓库不在仓库列表中: ${repo}` };
    }
    const key = `${l1}\u0000${l2}`;
    if (seen.has(key)) return { error: `责任田重复: ${l1}/${l2}` };
    seen.add(key);
    responsibility.push({ l1, l2, owner, repo, tags });
  }
  if (!responsibility.length) return { error: '至少保留一个责任田' };
  return { responsibility };
}

// ==================== 设置 bootstrap ====================

/**
 * 用 YAML 当前值作为首次默认值，从 config 表加载问题管理设置并注入 config 覆盖层。
 * 失败仅记录日志，回退 YAML（不影响服务启动）。
 */
async function initSettings(pool) {
  try {
    const teamCfg = config.loadTeamConfig();
    const gitlabCfg = config.loadGitlabConfig();
    const defaults = {
      members: (teamCfg.team || []).map(m => ({
        code: m.code,
        name: m.name,
        ...(m.gitlab_username ? { gitlab_username: m.gitlab_username } : {}),
      })),
      // DB 只存页面字段；original_project 用于改名时对回 YAML 里的 token
      repos: (gitlabCfg.issue_repos || []).map(r => ({
        name: r.name,
        project: r.project,
        description: r.description || '',
        original_project: r.original_project || r.project,
      })),
      responsibility: (teamCfg.responsibility || []).map(r => ({
        l1: r.l1,
        l2: r.l2,
        owner: r.owner || '',
        repo: r.repo || '',
        tags: Array.isArray(r.tags) ? r.tags : [],
      })),
    };
    const snap = await issueSettingsStore.init(pool, defaults, log);
    config.applyIssueSettingsOverrides(snap);
    settingsReady = issueSettingsStore.isReady();
    log.info('[问题管理] 设置已从数据库加载');
  } catch (e) {
    log.error('[问题管理] 设置初始化失败，回退 YAML:', e.message);
  }
}

// ==================== 路由 ====================

function register(router) {
  // 问题管理仅 HCI&SCP 产品可用；未指定产品（null）时保持可用，避免旧调用方无头访问被误拦
  const ensureProduct = (req, res, next) => {
    if (req.productCode && req.productCode !== ISSUE_PRODUCT_CODE) {
      return res.status(400).json({ error: ISSUE_PRODUCT_ERROR });
    }
    return next();
  };

  // 团队 issue 聚合（合并 issue_repos 所有仓库，仅返回团队成员提交的）
  // 查询参数 lean=1 时列表不带 description（描述按需走 /api/team/issues/detail，避免单次返回 10MB+ 描述）
  router.get('/api/team/issues', ensureProduct, async (req, res) => {
    try {
      const lean = req.query.lean === '1' || req.query.lean === 'true';
      // 优先从数据库读
      const teamConfig = config.loadTeamMembersConfig();
      const members = Array.isArray(teamConfig.team_members) ? teamConfig.team_members : [];
      if (members.length === 0) {
        return res.json({ data: [], source: 'db-empty', warning: '团队成员名单为空，请先在 config/team.yaml 配置' });
      }
      const memberSet = new Set(members);
      const listOpts = lean
        ? { teamMembers: memberSet, includeDescription: false }
        : { teamMembers: memberSet };

      let dbIssues = [];
      try {
        dbIssues = await platformDb.listGitlabIssues(listOpts);
      } catch (e) {
        log.warn('[Team Issues] 数据库读取失败，回退到直接拉取:', e.message);
      }

      if (dbIssues.length > 0) {
        log.info(`[Team Issues] 从数据库返回 ${dbIssues.length} 条`);
        return res.json({ data: dbIssues, source: 'db', count: dbIssues.length });
      }

      // DB 没数据，走原来的实时拉取逻辑（并写入 DB）
      const now = Date.now();
      if (teamIssuesCache.data && (now - teamIssuesCache.ts) < TEAM_ISSUES_CACHE_TTL) {
        return res.json({ data: teamIssuesCache.data, source: 'memory-cache' });
      }

      const tokensByDomain = tokensFromRequest(req);
      const syncResult = await _syncAllReposToDb(tokensByDomain, actorIdOf(req));
      const freshIssues = await platformDb.listGitlabIssues(listOpts);
      teamIssuesCache = { data: freshIssues, ts: Date.now() };
      res.json({ data: freshIssues, source: 'gitlab-fresh', count: freshIssues.length, syncResult });
    } catch (error) {
      log.error('[Team Issues] 聚合失败:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // 单条 issue 描述（团队列表 lean 模式下展开行按需取）
  router.get('/api/team/issues/detail', ensureProduct, async (req, res) => {
    try {
      const repoName = String(req.query.repo_name || '').trim();
      const iid = Number(req.query.iid);
      if (!repoName || !Number.isInteger(iid) || iid <= 0) {
        return res.status(400).json({ error: '缺少 repo_name 或 iid 参数' });
      }
      const description = await platformDb.getGitlabIssueDescription(repoName, iid);
      if (description === null) {
        return res.status(404).json({ error: '问题不存在' });
      }
      res.json({ success: true, description });
    } catch (error) {
      log.error('[Team Issues] 读取问题描述失败:', error.message);
      res.status(500).json({ error: error.message });
    }
  });

  // 强制同步接口（问题管理页「同步」按钮、定时任务 issue_sync 触发）
  router.post('/api/team/issues/sync', ensureProduct, async (req, res) => {
    try {
      const tokensByDomain = tokensFromRequest(req);
      const result = await _syncAllReposToDb(tokensByDomain, actorIdOf(req));

      // 更新定时配置里的 last_sync
      try {
        await platformDb.updateGitlabIssuesSyncConfig({
          lastSyncAt: new Date(),
          lastSyncStatus: 'success',
          lastSyncCount: result.total,
          lastSyncMsg: `同步 ${result.repos} 个仓库，共 ${result.total} 条 issue`
        });
      } catch (e) {
        log.warn('[Team Issues] 更新同步状态失败:', e.message);
      }

      // 失效内存缓存
      teamIssuesCache = { data: null, ts: 0 };

      // 返回最新的 DB 数据（不带 description，避免响应体过大；详情走 /api/team/issues/detail）
      const teamConfig = config.loadTeamMembersConfig();
      const members = Array.isArray(teamConfig.team_members) ? teamConfig.team_members : [];
      const memberSet = new Set(members);
      const freshIssues = await platformDb.listGitlabIssues({ teamMembers: memberSet, includeDescription: false });

      res.json({ success: true, ...result, data: freshIssues });
    } catch (error) {
      log.error('[Team Issues] 同步失败:', error.message);
      try {
        await platformDb.updateGitlabIssuesSyncConfig({
          lastSyncAt: new Date(),
          lastSyncStatus: 'failed',
          lastSyncMsg: error.message
        });
      } catch (e) {
        log.warn('[Team Issues] 更新失败状态失败:', e.message);
      }
      res.status(500).json({ error: error.message });
    }
  });

  // 读取设置：人员和仓库；GitLab 用户名缺失时从已同步 issue 反推一个建议值
  router.get('/api/team/settings', ensureProduct, async (req, res) => {
    try {
      const team = config.loadTeamConfig().team || [];
      let authorMap = new Map();
      try {
        authorMap = await platformDb.getGitlabAuthorNameMap();
      } catch (e) {
        log.warn('[Team Settings] 读取作者映射失败:', e.message);
      }
      const members = team.map(m => {
        const code = String(m.code || '').trim();
        const name = String(m.name || '').trim();
        let username = String(m.gitlab_username || '').trim();
        if (!username) {
          const hit = authorMap.get(`${name}${code}`) || authorMap.get(name);
          if (hit && hit.author) username = hit.author;
        }
        return { code, name, gitlab_username: username };
      });
      const repos = (config.loadGitlabConfig().issue_repos || []).map(r => ({
        name: r.name || '',
        project: r.project || '',
        description: r.description || ''
      }));
      const responsibility = (config.loadTeamConfig().responsibility || [])
        .map(x => ({
          l1: String(x.l1 || '').trim(),
          l2: String(x.l2 || '').trim(),
          owner: String(x.owner || '').trim(),
          repo: String(x.repo || '').trim(),
          tags: Array.isArray(x.tags) ? x.tags.map(t => String(t).trim()).filter(Boolean) : []
        }))
        .filter(x => x.l1 && x.l2);
      // 设置不再限制管理员权限：任何已登录用户都可以修改人员和仓库配置
      res.json({ success: true, canEdit: true, members, repos, responsibility });
    } catch (e) {
      log.error('[Team Settings] 读取失败:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // 保存设置：写 DB（config 表）后清缓存，下次同步立即用新名单/仓库
  router.put('/api/team/settings', ensureProduct, async (req, res) => {
    try {
      const uid = actorIdOf(req);
      const body = req.body || {};
      const m = normalizeIssueSettingsMembers(body.members);
      if (m.error) return res.status(400).json({ error: m.error });
      const r = normalizeIssueSettingsRepos(body.repos);
      if (r.error) return res.status(400).json({ error: r.error });

      if (Array.isArray(body.repos) && r.repos.length) {
        const repoError = await validateIssueRepoProjects(r.repos, uid);
        if (repoError) return res.status(400).json({ error: repoError });
      }

      // 责任田的 repo 必须来自本次提交的仓库列表；改名时按 original_project 跟随
      const allowedProjects = new Set(r.repos.map(x => x.project));
      const renameMap = new Map();
      for (const x of r.repos) {
        if (x.original_project && x.original_project !== x.project) {
          renameMap.set(x.original_project, x.project);
        }
      }
      let savedResponsibility = null;
      if (body.responsibility !== undefined) {
        const resp = normalizeIssueSettingsResponsibility(
          body.responsibility, allowedProjects, renameMap);
        if (resp.error) return res.status(400).json({ error: resp.error });
        savedResponsibility = resp.responsibility;
      }

      // 设置改存 DB（config 表）；失败不回退写 YAML
      const saved = await issueSettingsStore.setMany({
        members: m.members,
        repos: r.repos,
        responsibility: savedResponsibility || undefined
      });
      if (!saved) {
        return res.status(503).json({ error: '设置存储未就绪，请稍后重试' });
      }
      config.applyIssueSettingsOverrides(saved);
      teamIssuesCache = { data: null, ts: 0 };

      res.json({
        success: true,
        members: saved.members,
        repos: saved.repos.map(({ original_project: _ignored, ...rest }) => rest),
        responsibility: savedResponsibility || saved.responsibility || []
      });
    } catch (e) {
      log.error('[Team Settings] 保存失败:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // 定时同步配置读取
  router.get('/api/issues/sync-config', ensureProduct, async (req, res) => {
    try {
      const cfg = await platformDb.getGitlabIssuesSyncConfig();
      res.json({ data: cfg });
    } catch (e) {
      log.error('[Issue Sync Config] 读取失败:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // 定时同步配置保存
  router.post('/api/issues/sync-config', ensureProduct, async (req, res) => {
    try {
      const { intervalMinutes } = req.body || {};
      if (typeof intervalMinutes !== 'number') {
        return res.status(400).json({ error: 'intervalMinutes 必须是数字' });
      }
      await platformDb.updateGitlabIssuesSyncConfig({ intervalMinutes });
      res.json({ success: true });
      // 定时间隔已不再驱动调度：同步统一由「设置-定时任务」的 issue_sync 负责，
      // 这里只保留配置读写（兼容旧页面/历史数据）。
    } catch (e) {
      log.error('[Issue Sync Config] 保存失败:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // 获取 GitLab Issue 列表（问题管理页「仓库视图」实时拉取）
  router.get('/api/gitlab/issues', ensureProduct, async (req, res) => {
    try {
      const { project, state, labels } = req.query;

      if (!project) {
        return res.status(400).json({ error: '请指定项目 project 参数' });
      }

      const gitlabConfig = config.loadGitlabConfig();
      let token = req.headers['x-gitlab-token'] || req.cookies?.gitlab_token;

      let baseUrl = gitlabConfig.gitlab?.base_url || '';
      let projectPath = project;

      if (project.startsWith('http://') || project.startsWith('https://')) {
        const urlObj = new URL(project);
        baseUrl = `${urlObj.protocol}//${urlObj.host}`;
        projectPath = urlObj.pathname.replace(/^\//, '').replace(/\/$/, '');
      }

      // 请求头没带 token 时，先按当前登录人去凭据表取（个人 > 共享），再退到 yaml
      if (!token) {
        let targetUrl = null;
        try { targetUrl = new URL(baseUrl); } catch (_) { targetUrl = null; }
        const candidates = targetUrl
          ? [`${targetUrl.protocol}//${targetUrl.host}`, targetUrl.hostname].filter(Boolean)
          : [];
        for (const host of candidates) {
          try {
            const cred = await credentialStore.find(host, {
              provider: 'gitlab', ownerId: actorIdOf(req),
            });
            if (cred && cred.secret) { token = cred.secret; break; }
          } catch (e) {
            log.warn(`[Issues] 查凭据表失败 host=${host}: ${e.message}`);
          }
        }
      }

      if (!token && gitlabConfig.issue_repos) {
        const repo = gitlabConfig.issue_repos.find(item =>
          item.project === project ||
          item.project === project.replace(/\/$/, '') ||
          project.includes(item.project)
        );
        if (repo && repo.token) {
          token = repo.token;
        }
      }

      let url = `${baseUrl}/api/v4/projects/${encodeURIComponent(projectPath)}/issues?per_page=100`;
      if (state) url += `&state=${encodeURIComponent(state)}`;
      if (labels) url += `&labels=${encodeURIComponent(labels)}`;

      const options = { method: 'GET', headers: {} };
      if (token) options.headers['Private-Token'] = token;

      const result = await externalService.gitlab.makeRequest(url, options);

      if (result.statusCode === 401) {
        return res.status(401).json({ error: '需要GitLab Token认证' });
      }
      if (result.statusCode === 404) {
        return res.status(404).json({ error: '项目不存在' });
      }
      if (result.statusCode < 200 || result.statusCode >= 300) {
        return res.status(result.statusCode || 500).json({ error: `GitLab 返回 ${result.statusCode}` });
      }

      const list = Array.isArray(result.data) ? result.data : [];
      const formattedIssues = list.map(issue => ({
        iid: issue.iid,
        title: issue.title,
        state: issue.state,
        author: issue.author?.username || '未知',
        author_name: issue.author?.name || issue.author?.username || '未知',
        created_at: issue.created_at,
        web_url: issue.web_url,
        labels: issue.labels || []
      }));

      res.json({ data: formattedIssues });
    } catch (error) {
      res.status(500).json({ error: error.message });
    }
  });

  return router;
}

/**
 * 初始化模块：注册问题管理路由并异步加载 DB 设置（首次用 YAML bootstrap）。
 */
function init(dbPool, extService, router) {
  externalService = extService;
  register(router);
  // 不阻塞服务启动；加载完成后通过 config.applyIssueSettingsOverrides 生效
  initSettings(dbPool).catch(e => log.error('[问题管理] 设置初始化异常:', e.message));
  return router;
}

module.exports = {
  init,
  register,
  initSettings,
  // 供测试使用
  normalizeIssueSettingsMembers,
  normalizeIssueSettingsRepos,
  validateIssueRepoProjects,
  normalizeIssueSettingsResponsibility,
  _syncAllReposToDb,
  isSettingsReady: () => settingsReady,
  _resetCacheForTest: () => { teamIssuesCache = { data: null, ts: 0 }; },
  _setExternalServiceForTest: (ext) => { externalService = ext; },
};
