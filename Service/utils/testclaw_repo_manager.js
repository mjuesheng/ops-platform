// 测试仓库 cache 管理
// 参考 docs/specs/2026-07-26-ai-failure-analysis-design.md
//
// 职责：
// 1. 根据 case_failure.pipeline_id 反查测试仓库（testclaw-scp 等）
// 2. ensureRepo：克隆或 fetch 仓库到本地 cache 路径
// 3. gitLogSince / gitShow / findFixCommit：找失败时间窗口内的修复 commit

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
// logger 模块只导出 createLogger 等工厂，本身没有 info/warn；
// 原来直接 require 后调 log.info(...) 会抛 TypeError，ensureRepo 一进日志分支就挂。
const log = require('./logger').createLogger('testclaw_repo_manager');

// spawnSync 在函数内动态 require，方便测试 mock
function spawnSyncGit(args) {
  // eslint-disable-next-line global-require
  const { spawnSync } = require('child_process');
  return spawnSync('git', args, { encoding: 'utf-8' });
}

const REPO_CONFIG_PATH = path.join(__dirname, '../../config/testclaw_repos.json');

function loadConfig() {
  if (!fs.existsSync(REPO_CONFIG_PATH)) return {};
  return JSON.parse(fs.readFileSync(REPO_CONFIG_PATH, 'utf-8'));
}

/**
 * 根据 pipeline_id 前缀找测试仓库配置
 * @param {string} pipelineId
 * @returns {Object|null} {key, repo_url, default_branch, pipeline_id_prefixes, cache_path}
 */
function findRepoByPipelineId(pipelineId) {
  if (!pipelineId) return null;
  const cfg = loadConfig();
  for (const [key, repo] of Object.entries(cfg)) {
    if (repo.pipeline_id_prefixes && repo.pipeline_id_prefixes.some(p => pipelineId.startsWith(p))) {
      return { key, ...repo };
    }
  }
  return null;
}

/**
 * 确保仓库 cache 存在并是最新
 * 不存在则 clone，存在则 fetch + checkout + pull
 */
function ensureRepo(repoKey) {
  const cfg = loadConfig();
  const repo = cfg[repoKey];
  if (!repo) throw new Error(`Unknown repo key: ${repoKey}`);
  const { repo_url, default_branch, cache_path } = repo;

  if (!fs.existsSync(cache_path)) {
    log.info(`[testclaw_repo_manager] clone ${repo_url} -> ${cache_path}`);
    fs.mkdirSync(path.dirname(cache_path), { recursive: true });
    execSync(`git clone ${repo_url} ${cache_path}`, { stdio: 'pipe', timeout: 60000 });
  } else {
    log.info(`[testclaw_repo_manager] fetch ${repoKey}`);
    try {
      execSync(`git -C ${cache_path} fetch --all`, { stdio: 'pipe', timeout: 30000 });
      execSync(`git -C ${cache_path} checkout ${default_branch}`, { stdio: 'pipe', timeout: 10000 });
      execSync(`git -C ${cache_path} pull`, { stdio: 'pipe', timeout: 30000 });
    } catch (e) {
      log.warn(`[testclaw_repo_manager] fetch failed: ${e.message}`);
    }
  }
  return cache_path;
}

/**
 * 查 commit 列表（按时间窗口 + 文件路径过滤）
 * @returns {Array<{hash, author, date, message}>}
 */
function gitLogSince(repoKey, filePath, sinceDate, untilDate) {
  const cfg = loadConfig();
  const repo = cfg[repoKey];
  if (!repo) throw new Error(`Unknown repo key: ${repoKey}`);
  const since = sinceDate instanceof Date ? sinceDate.toISOString().slice(0, 10) : String(sinceDate).slice(0, 10);
  const until = untilDate instanceof Date ? untilDate.toISOString().slice(0, 10) : String(untilDate).slice(0, 10);
  const out = spawnSyncGit(['-C', repo.cache_path, 'log',
    `--since=${since}`, `--until=${until}`,
    `--pretty=format:%H|%an|%ad|%s`, '--date=iso', '--', filePath]);
  if (out.status !== 0 || !out.stdout) return [];
  return out.stdout.split('\n').filter(Boolean).map(line => {
    const [hash, author, date, ...msgParts] = line.split('|');
    return { hash, author, date, message: msgParts.join('|') };
  });
}

/**
 * 取 commit 的 diff
 */
function gitShow(repoKey, commitId, filePath) {
  const cfg = loadConfig();
  const repo = cfg[repoKey];
  if (!repo) throw new Error(`Unknown repo key: ${repoKey}`);
  const out = spawnSyncGit(['-C', repo.cache_path, 'show', commitId, '--', filePath]);
  if (out.status !== 0) return '';
  return out.stdout;
}

/**
 * 找失败时间前后 7 天内、修改了 filePath 的 commit
 * @param {Date} failureTime 失败时间
 * @returns {Object|null} {hash, author, date, message}
 */
function findFixCommit(repoKey, filePath, failureTime) {
  const since = new Date(failureTime.getTime() - 7 * 24 * 3600 * 1000);
  const until = new Date(failureTime.getTime() + 24 * 3600 * 1000);
  const commits = gitLogSince(repoKey, filePath, since, until);
  return commits.length > 0 ? commits[0] : null;
}

module.exports = { findRepoByPipelineId, ensureRepo, gitLogSince, gitShow, findFixCommit, loadConfig };
