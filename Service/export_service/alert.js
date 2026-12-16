/**
 * 告警通知模块
 * 支持通过DIM平台发送消息通知给指定用户或频道
 */

const path = require('path');
const https = require('https');
const http = require('http');
const config = require('../../config');

/**
 * 加载告警配置（委托给 config/index.js）
 */
function loadAlertConfig() {
  return config.loadAlertConfig();
}


/**
 * 发送HTTP请求
 * @param {string} urlStr - URL字符串
 * @param {Object} options - 请求选项
 * @param {Object} data - 请求数据（POST时使用）
 * @returns {Promise<Object>}
 */
function sendRequest(urlStr, options, data = null) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const protocol = url.protocol === 'https:' ? https : http;

    const reqOptions = {
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      method: options.method || 'GET',
      headers: options.headers || {}
    };

    const req = protocol.request(reqOptions, (res) => {
      let body = '';
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const result = body ? JSON.parse(body) : {};
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(result);
          } else {
            reject(new Error(result.message || `HTTP ${res.statusCode}`));
          }
        } catch (e) {
          reject(new Error(`解析响应失败: ${e.message}`));
        }
      });
    });

    req.on('error', (e) => {
      reject(e);
    });

    // 设置超时
    req.setTimeout(30000, () => {
      req.destroy();
      reject(new Error('请求超时'));
    });

    if (data && reqOptions.method !== 'GET') {
      req.write(JSON.stringify(data));
    }
    req.end();
  });
}

/**
 * DIM告警类
 */
class DimAlert {
  constructor(botId, botToken, dimUrl) {
    const config = loadAlertConfig();
    this.botId = botId || config.dim.bot_id;
    this.botToken = botToken || config.dim.bot_token;
    this.dimUrl = dimUrl || config.dim.dim_url;
    // botToken 已包含 Bearer 前缀，直接使用
    this.headers = {
      'Authorization': this.botToken,
      'Content-Type': 'application/json'
    };
  }

  /**
   * 通过用户名获取用户ID (GET请求)
   * @param {string} username - 用户名（工号）
   * @returns {Promise<string>} 用户ID
   */
  async getUserIdByUsername(username) {
    const config = loadAlertConfig();
    // 替换路径中的 {username}
    const uri = config.dim.get_user_id_uri.replace('{username}', username);
    const url = `${this.dimUrl}${uri}`;

    try {
      const result = await sendRequest(url, {
        method: 'GET',
        headers: this.headers
      });

      if (!result || !result.id) {
        throw new Error(`用户 ${username} 不存在`);
      }
      return result.id;
    } catch (error) {
      // 如果工号是纯数字，尝试加 w 前缀
      if (/^\d+$/.test(username)) {
        const wUsername = `w${username}`;
        const wUri = config.dim.get_user_id_uri.replace('{username}', wUsername);
        const wUrl = `${this.dimUrl}${wUri}`;

        try {
          const result = await sendRequest(wUrl, {
            method: 'GET',
            headers: this.headers
          });
          if (result && result.id) {
            return result.id;
          }
        } catch (e) {
          // 两种方式都失败，抛出原始错误
        }
      }
      throw error;
    }
  }

  /**
   * 通过姓名搜索用户
   * @param {string} name - 用户姓名
   * @returns {Promise<Object|null>} 用户信息 { id, username, nickname } 或 null
   */
  async searchUserByName(name) {
    const url = `${this.dimUrl}/api/v4/users/search?term=${encodeURIComponent(name)}`;

    try {
      const result = await sendRequest(url, {
        method: 'GET',
        headers: this.headers
      });

      if (result && result.length > 0) {
        // 查找匹配的用户
        for (const user of result) {
          if (user.nickname === name || user.username === name) {
            return {
              id: user.id,
              username: user.username,
              nickname: user.nickname
            };
          }
        }
        // 如果没有精确匹配，返回第一个结果
        const firstUser = result[0];
        return {
          id: firstUser.id,
          username: firstUser.username,
          nickname: firstUser.nickname
        };
      }
      return null;
    } catch (error) {
      console.error(`[Alert] 搜索用户失败 (${name}):`, error.message);
      return null;
    }
  }

  /**
   * 通过姓名在频道成员中搜索用户
   * @param {string} name - 用户姓名
   * @param {string} channelId - 频道ID
   * @returns {Promise<Object|null>} 用户信息 { id, username, nickname } 或 null
   */
  async searchUserInChannel(name, channelId) {
    try {
      const url = `${this.dimUrl}/api/v4/users?in_channel=${channelId}&page=0&per_page=100&sort=admin`;
      const result = await sendRequest(url, {
        method: 'GET',
        headers: this.headers
      });

      if (result && result.length > 0) {
        // 遍历频道成员，查找姓名匹配的用户
        for (const user of result) {
          const firstName = (user.first_name || '').trim();
          const nickname = (user.nickname || '').trim();

          // 跳过空名字
          if (!firstName && !nickname) continue;

          // 精确匹配优先：姓名完全等于 first_name 或 nickname
          if (firstName === name || nickname === name) {
            return {
              id: user.id,
              username: user.username,
              nickname: nickname || firstName
            };
          }

          // 次级匹配：first_name 或 nickname 包含姓名（处理带工号后缀的情况）
          if (firstName.startsWith(name) || nickname.startsWith(name)) {
            return {
              id: user.id,
              username: user.username,
              nickname: nickname || firstName
            };
          }
        }
      }
      return null;
    } catch (error) {
      console.error(`[Alert] 搜索频道成员失败 (${name}):`, error.message);
      return null;
    }
  }

  /**
   * 通过team_name和channel_name获取channel_id
   * @param {string} teamName - 团队名
   * @param {string} channelName - 频道名
   * @returns {Promise<string>} 频道ID
   */
  async getChannelIdByName(teamName, channelName) {
    const config = loadAlertConfig();
    const uri = config.dim.get_channel_id_uri
      .replace('{team_name}', teamName)
      .replace('{channel_name}', channelName);
    const url = `${this.dimUrl}${uri}`;

    const result = await sendRequest(url, {
      method: 'GET',
      headers: this.headers
    });

    if (!result || !result.id) {
      throw new Error(`频道 ${teamName}/${channelName} 不存在`);
    }
    return result.id;
  }

  /**
   * 创建私信频道
   * @param {string} receiverId - 接收者ID
   * @returns {Promise<string>} 频道ID
   */
  async createMeet(receiverId) {
    const config = loadAlertConfig();
    const url = `${this.dimUrl}${config.dim.create_meet_uri}`;
    const data = [receiverId, this.botId];

    const result = await sendRequest(url, {
      method: 'POST',
      headers: this.headers
    }, data);

    if (!result || !result.id) {
      throw new Error('创建私信频道失败');
    }
    return result.id;
  }

  /**
   * 发送消息
   * @param {string} channelId - 频道ID
   * @param {string} message - 消息内容
   */
  async sendMessage(channelId, message) {
    const config = loadAlertConfig();
    const url = `${this.dimUrl}${config.dim.send_message_uri}`;
    const data = {
      channel_id: channelId,
      message: message
    };

    await sendRequest(url, {
      method: 'POST',
      headers: this.headers
    }, data);
  }

  /**
   * 发送消息给指定用户
   * @param {string} username - 用户名（工号）
   * @param {string} content - 消息内容
   */
  async sendToUser(username, content) {
    if (!username) {
      throw new Error('接收者用户名不能为空');
    }

    const userId = await this.getUserIdByUsername(username);
    const channelId = await this.createMeet(userId);
    await this.sendMessage(channelId, content);
  }

  /**
   * 发送消息给多个用户
   * @param {string[]} usernames - 用户名列表
   * @param {string} content - 消息内容
   */
  async sendToUsers(usernames, content) {
    if (!usernames || usernames.length === 0) {
      throw new Error('接收者列表不能为空');
    }

    for (const username of usernames) {
      try {
        await this.sendToUser(username, content);
      } catch (error) {
        console.error(`[Alert] 发送给 ${username} 失败:`, error.message);
      }
    }
  }

  /**
   * 发送消息到频道（通过team_name和channel_name）
   * @param {string} teamName - 团队名
   * @param {string} channelName - 频道名
   * @param {string} content - 消息内容
   */
  async sendToChannelByName(teamName, channelName, content) {
    if (!teamName || !channelName) {
      throw new Error('团队名和频道名不能为空');
    }
    const channelId = await this.getChannelIdByName(teamName, channelName);
    await this.sendMessage(channelId, content);
  }

  /**
   * 发送消息到频道（直接用channel_id）
   * @param {string} channelId - 频道ID
   * @param {string} content - 消息内容
   */
  async sendToChannel(channelId, content) {
    if (!channelId) {
      throw new Error('频道ID不能为空');
    }
    await this.sendMessage(channelId, content);
  }
}

/**
 * 发送告警通知（统一入口）
 * @param {Object} options - 告警选项
 * @param {string|string[]} options.receivers - 接收者（用户名或工号列表）
 * @param {string} options.channel - 频道ID（可选，与receivers二选一）
 * @param {string} options.message - 消息内容
 * @param {string} options.platform - 平台类型，默认 'dim'
 * @param {number} options.retry - 重试次数，默认从配置读取
 * @returns {Promise<Object>} 发送结果
 */
async function sendAlert(options) {
  const config = loadAlertConfig();

  // 检查是否启用告警
  if (!config.enabled) {
    console.log('[Alert] 告警功能未启用');
    return { success: false, message: '告警功能未启用' };
  }

  const {
    receivers = config.default_receivers,
    channel = config.default_channel,
    message,
    platform = 'dim',
    retry = config.retry_times
  } = options;

  if (!message) {
    throw new Error('消息内容不能为空');
  }

  // 目前只支持DIM平台
  if (platform !== 'dim') {
    throw new Error(`不支持的平台: ${platform}`);
  }

  const dim = new DimAlert();
  let lastError = null;
  let attempts = 0;

  // 带重试的发送逻辑
  while (attempts < retry) {
    attempts++;
    try {
      // 优先发送给用户
      if (receivers && receivers.length > 0) {
        const receiverList = Array.isArray(receivers) ? receivers : [receivers];
        await dim.sendToUsers(receiverList, message);
        return { success: true, sentTo: 'users', receivers: receiverList };
      }
      // 否则发送到频道
      else if (channel) {
        await dim.sendToChannel(channel, message);
        return { success: true, sentTo: 'channel', channel };
      }
      else {
        throw new Error('未指定接收者或频道');
      }
    } catch (error) {
      lastError = error;
      console.error(`[Alert] 发送失败 (第${attempts}次):`, error.message);

      // 如果还有重试机会，等待后重试
      if (attempts < retry) {
        await new Promise(resolve => setTimeout(resolve, config.retry_interval));
      }
    }
  }

  return { success: false, error: lastError?.message };
}

/**
 * 快捷方法：发送给指定用户
 * @param {string|string[]} usernames - 用户名（工号）或列表
 * @param {string} message - 消息内容
 */
async function sendToUser(usernames, message) {
  return sendAlert({ receivers: usernames, message });
}

/**
 * 快捷方法：发送到频道
 * @param {string} channelId - 频道ID
 * @param {string} message - 消息内容
 */
async function sendToChannel(channelId, message) {
  return sendAlert({ channel: channelId, message });
}


module.exports = {
  loadAlertConfig,
  DimAlert
};
