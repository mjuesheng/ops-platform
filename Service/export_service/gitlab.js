/**
 * GitLab API 服务模块
 * 处理GitLab相关操作：Issue创建、项目管理等
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const logger = require('../utils/logger');
const log = logger.createLogger('gitlab');

// GitLab 配置文件路径
const GITLAB_CONFIG_FILE = path.join(__dirname, '../../config/gitlab.yaml');

/**
 * 加载GitLab配置
 */
function loadGitlabConfig() {
  try {
    if (fs.existsSync(GITLAB_CONFIG_FILE)) {
      return yaml.load(fs.readFileSync(GITLAB_CONFIG_FILE, 'utf8'));
    }
  } catch (e) {
    log.error('[GitLab] 加载配置失败:', e.message);
  }
  return { gitlab: { base_url: '', project: '', token: '', assignee: '', labels: [] } };
}

/**
 * 发送HTTP请求
 */
function makeRequest(url, options, body = null, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const urlObj = new URL(url);
    const protocol = urlObj.protocol === 'https:' ? https : http;

    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: options.headers || {}
    };

    const req = protocol.request(reqOptions, (res) => {
      // 跟随 3xx 重定向（常见：http → https 强制跳转）
      if ((res.statusCode === 301 || res.statusCode === 302 || res.statusCode === 303 || res.statusCode === 307 || res.statusCode === 308) && res.headers.location && maxRedirects > 0) {
        let nextUrl = res.headers.location;
        // 处理相对路径
        if (nextUrl.startsWith('/')) {
          nextUrl = `${urlObj.protocol}//${urlObj.host}${nextUrl}`;
        }
        log.info(`[GitLab] 跟随重定向: ${res.statusCode} → ${nextUrl}`);
        res.resume();  // 释放当前响应
        makeRequest(nextUrl, options, body, maxRedirects - 1).then(resolve).catch(reject);
        return;
      }

      // 不 setEncoding 时 chunk 是 Buffer，字符串拼接会按块各自 UTF-8 解码，
      // 多字节汉字正好跨块时会被解成 U+FFFD（页面上显示为乱码）。
      res.setEncoding('utf8');
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({
            statusCode: res.statusCode,
            data: JSON.parse(data)
          });
        } catch (e) {
          resolve({
            statusCode: res.statusCode,
            data: data
          });
        }
      });
    });

    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

/**
 * 获取当前 Token 对应的用户信息
 * @param {string} token - GitLab Access Token
 * @param {string} baseUrl - 可选，指定 GitLab URL（用于前端传入的 token）
 * @returns {Promise<Object>} 用户信息 { id, username, name, email, avatar_url }
 */
async function getCurrentUser(token, baseUrl) {
  const config = baseUrl
    ? { base_url: baseUrl }
    : loadGitlabConfig().gitlab;

  if (!token) {
    throw new Error('Token不能为空');
  }

  const url = `${config.base_url}/api/v4/user`;
  log.info(`[GitLab] 获取用户信息: ${url}`);
  log.info(`[GitLab] 请求URL: ${url}, hasToken: ${!!token}`);

  const response = await makeRequest(url, {
    method: 'GET',
    headers: { 'Private-Token': token }
  });

  log.info(`[GitLab] 响应状态码: ${response.statusCode}`);

  if (response.statusCode === 200) {
    return {
      id: response.data.id,
      username: response.data.username,
      name: response.data.name,
      email: response.data.email,
      avatar_url: response.data.avatar_url
    };
  }

  const errorMsg = response.data?.message || response.data?.error || `HTTP ${response.statusCode}`;
  log.warn(`[GitLab] 获取用户信息失败: ${errorMsg}`);
  throw new Error(errorMsg);
}

/**
 * 创建GitLab Issue
 */
async function createIssue(issueData) {
  const config = loadGitlabConfig().gitlab;

  if (!config.base_url || !config.project || !config.token) {
    throw new Error('GitLab配置不完整');
  }

  const url = `${config.base_url}/api/v4/projects/${encodeURIComponent(config.project)}/issues`;

  const body = {
    title: issueData.title,
    description: issueData.description,
    labels: issueData.labels || config.labels || []
  };

  // 只有勾选"通知处理人"时才设置指派人
  if (issueData.notify_assignee !== false && issueData.assignee_ids) {
    body.assignee_ids = issueData.assignee_ids;
  } else if (issueData.notify_assignee !== false && config.assignee) {
    body.assignee_ids = [config.assignee];
  }

  const response = await makeRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Private-Token': config.token
    }
  }, body);

  if (response.statusCode === 201) {
    return {
      success: true,
      issue: response.data,
      url: response.data.web_url
    };
  } else {
    throw new Error(response.data.message || '创建Issue失败');
  }
}

/**
 * 获取项目列表
 */
async function getProjects() {
  const config = loadGitlabConfig().gitlab;

  if (!config.base_url || !config.token) {
    throw new Error('GitLab配置不完整');
  }

  const url = `${config.base_url}/api/v4/projects?membership=true&per_page=100`;

  const response = await makeRequest(url, {
    method: 'GET',
    headers: {
      'Private-Token': config.token
    }
  });

  if (response.statusCode === 200) {
    return response.data;
  } else {
    throw new Error(response.data.message || '获取项目列表失败');
  }
}

/**
 * 获取Issue列表
 */
async function getIssues(params = {}) {
  const config = loadGitlabConfig().gitlab;

  if (!config.base_url || !config.project || !config.token) {
    throw new Error('GitLab配置不完整');
  }

  const queryParams = new URLSearchParams(params).toString();
  const url = `${config.base_url}/api/v4/projects/${encodeURIComponent(config.project)}/issues?${queryParams}`;

  const response = await makeRequest(url, {
    method: 'GET',
    headers: {
      'Private-Token': config.token
    }
  });

  if (response.statusCode === 200) {
    return response.data;
  } else {
    throw new Error(response.data.message || '获取Issue列表失败');
  }
}

/**
 * 更新Issue
 */
async function updateIssue(issueIid, updateData) {
  const config = loadGitlabConfig().gitlab;

  if (!config.base_url || !config.project || !config.token) {
    throw new Error('GitLab配置不完整');
  }

  const url = `${config.base_url}/api/v4/projects/${encodeURIComponent(config.project)}/issues/${issueIid}`;

  const response = await makeRequest(url, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'Private-Token': config.token
    }
  }, updateData);

  if (response.statusCode === 200) {
    return response.data;
  } else {
    throw new Error(response.data.message || '更新Issue失败');
  }
}

/**
 * 添加Issue评论
 */
async function addIssueComment(issueIid, comment) {
  const config = loadGitlabConfig().gitlab;

  if (!config.base_url || !config.project || !config.token) {
    throw new Error('GitLab配置不完整');
  }

  const url = `${config.base_url}/api/v4/projects/${encodeURIComponent(config.project)}/issues/${issueIid}/notes`;

  const response = await makeRequest(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Private-Token': config.token
    }
  }, { body: comment });

  if (response.statusCode === 201) {
    return response.data;
  } else {
    throw new Error(response.data.message || '添加评论失败');
  }
}

/**
 * 从配置文件获取 GitLab Token 对应的用户信息
 * 用于升级通知等场景
 * @returns {Promise<Object|null>} 用户信息或 null
 */
async function getTokenUserInfo() {
  const config = loadGitlabConfig().gitlab;
  if (!config.token) {
    log.info('[GitLab] 未配置 token');
    return null;
  }

  try {
    const userInfo = await getCurrentUser(config.token, config.base_url);
    log.info(`[GitLab] Token用户: ${userInfo.username} (${userInfo.name})`);
    return userInfo;
  } catch (e) {
    log.warn('[GitLab] 获取Token用户信息失败:', e.message);
    return null;
  }
}

module.exports = {
  loadGitlabConfig,
  makeRequest,
  getCurrentUser,
  getTokenUserInfo,
  createIssue,
  getProjects,
  getIssues,
  updateIssue,
  addIssueComment
};