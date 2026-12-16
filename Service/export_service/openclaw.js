const WebSocket = require('ws');
const crypto = require('crypto');
const yaml = require('js-yaml');
const fs = require('fs');
const logger = require('../utils/logger');
const log = logger.createLogger('openclaw');

let config = null;
let aiConfigPath = null;

// 用户 AI 配置存储（userId → { baseUrl, hookToken }）
// 由调用方（ai.js）通过 setUserConfig(userId, baseUrl, hookToken) 设置
const userConfigs = new Map();

// 连接池：key = "baseUrl|hookToken"，value = WsConnection 实例
const connectionPool = new Map();

function init(path) {
  aiConfigPath = path;
  loadConfig();
}

function loadConfig() {
  try {
    if (aiConfigPath && fs.existsSync(aiConfigPath)) {
      const content = fs.readFileSync(aiConfigPath, 'utf8');
      config = yaml.load(content);
      log.info(`[OpenClaw] 配置加载成功: ${config.openclaw?.base_url}`);
    }
  } catch (err) {
    log.error(`[OpenClaw] 配置加载失败: ${err.message}`);
    config = null;
  }
}

function getConfig() {
  if (!config) loadConfig();
  return config;
}

/**
 * 从磁盘重新加载（config.updateAiAgents 写完 ai.yaml 后调用）。
 *
 * 本模块与 config/index.js 各缓存一份 ai.yaml，写成两处就必须两边都刷新；
 * 否则本模块下一次 updateConfig 会用旧 agents 覆盖刚写进去的技能声明。
 */
function reload() {
  loadConfig();
}

function updateConfig(newConfig) {
  try {
    if (!config || !aiConfigPath) return false;
    if (newConfig.openclaw) config.openclaw = { ...config.openclaw, ...newConfig.openclaw };
    if (newConfig.quick_actions) config.quick_actions = newConfig.quick_actions;
    if (newConfig.settings) config.settings = { ...config.settings, ...newConfig.settings };
    // agents 的写入源头是 config.updateAiAgents（带校验、按 id 合并）。
    // 本模块自己也缓存了整份 ai.yaml，若不跟着更新，下一次写回会用旧 agents 覆盖掉，
    // 所以这里只同步不校验；校验与落盘由 updateAiAgents 负责。
    if (newConfig.agents) config.agents = newConfig.agents;
    // CSC 配置不再存入 ai.yaml，改为存入 user_config 数据库（按维护人）
    fs.writeFileSync(aiConfigPath, yaml.dump(config), 'utf8');
    log.info('[OpenClaw] 配置已更新');
    return true;
  } catch (err) {
    log.error(`[OpenClaw] 配置更新失败: ${err.message}`);
    return false;
  }
}

// 设置用户 AI 配置（按 userId 隔离）
function setUserConfig(userId, baseUrl, hookToken) {
  if (!baseUrl && !hookToken) {
    userConfigs.delete(userId);
  } else {
    userConfigs.set(userId, { baseUrl, hookToken });
  }
}

// 获取用户 AI 配置
function getUserConfig(userId) {
  return userConfigs.get(userId) || null;
}

// 获取用户的 configKey
function getUserConfigKey(userId) {
  const uc = getUserConfig(userId);
  if (!uc?.baseUrl || !uc?.hookToken) return null;
  return `${uc.baseUrl}|${uc.hookToken}`;
}

// 获取连接池中的连接（不存在则创建）
async function getOrCreateConnection(configKey, baseUrl, authToken) {
  if (connectionPool.has(configKey)) {
    const conn = connectionPool.get(configKey);
    // connect() 失败时池里会留下 ws 仍为 null 的条目，直接读 readyState 会抛 TypeError
    if (conn && conn.ws && conn.ws.readyState === WebSocket.OPEN) return conn;
    // 连接已断开/未建立，清理后重建
    connectionPool.delete(configKey);
  }

  const conn = new WsConnection(configKey, baseUrl, authToken);
  connectionPool.set(configKey, conn);
  try {
    await conn.connect();
  } catch (e) {
    // 建连失败必须把池里的半成品摘掉，否则下次会拿到 ws=null 的坏条目
    connectionPool.delete(configKey);
    throw e;
  }
  return conn;
}


// 单个 WebSocket 连接及其所有状态（与 configKey 一一对应）
class WsConnection {
  constructor(configKey, baseUrl, authToken) {
    this.configKey = configKey;
    this.baseUrl = baseUrl;
    this.authToken = authToken;
    this.ws = null;
    this.messageBuffer = '';
    this.pendingRequests = new Map();   // id → { resolve, reject, timeout }
    this.chatSessions = new Map();       // sessionKey → session state
  }

  buildWsUrl() {
    const url = new URL(this.baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = url.pathname.replace(/\/$/, '') + '/ws';
    return url.toString();
  }

  connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (err, val) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve(val);
      };

      const timer = setTimeout(() => settle(new Error('connect timeout')), 30000);

      const wsUrl = this.buildWsUrl();
      log.info(`[OpenClaw] 连接 WebSocket: ${wsUrl} ${this.authToken ? '(token已设置)' : '(无token)'}`);

      this.ws = new WebSocket(wsUrl, {
        headers: this.authToken ? { 'Authorization': `Bearer ${this.authToken}` } : {}
      });

      this.ws.on('open', () => {
        log.info(`[OpenClaw] WS 已打开: ${this.configKey.substring(0, 50)}`);
      });

      this.ws.on('error', (err) => {
        log.error(`[OpenClaw] WS 错误: ${err.message}`);
        if (!settled) settle(err);
      });

      this.ws.on('close', (code, reason) => {
        const reasonStr = reason.toString();
        log.info(`[OpenClaw] WS 关闭: ${code} ${reasonStr} ${this.configKey.substring(0, 50)}`);
        const errMsg = `WS 关闭: ${code}${reasonStr ? ' ' + reasonStr : ''}`;
        if (!settled) settle(new Error(errMsg));
        // 拒绝所有活跃请求
        this.pendingRequests.forEach((p) => p.reject(new Error(errMsg)));
        this.pendingRequests.clear();
        this.chatSessions.forEach((s) => {
          clearTimeout(s.timeout);
          s.reject?.(new Error(errMsg));
        });
        this.chatSessions.clear();
      });

      this.ws.on('message', (data) => {
        this.handleMessage(data.toString(), { settle, timer });
      });
    });
  }

  handleMessage(raw, ctx) {
    this.messageBuffer += raw;
    if (this.messageBuffer.indexOf('\n') === -1) {
      const frame = this.messageBuffer;
      this.messageBuffer = '';
      try {
        this.dispatchMessage(JSON.parse(frame), ctx);
      } catch (e) {
        log.error(`[OpenClaw] 解析失败: ${e.message}`);
      }
      return;
    }
    const frames = this.messageBuffer.split('\n');
    this.messageBuffer = frames.pop() || '';
    for (const frame of frames) {
      if (!frame.trim()) continue;
      try {
        this.dispatchMessage(JSON.parse(frame), ctx);
      } catch (e) {
        log.error(`[OpenClaw] 解析失败: ${e.message}`);
      }
    }
  }

  dispatchMessage(msg, ctx) {
    // connect.challenge
    if (msg.type === 'event' && msg.event === 'connect.challenge' && ctx) {
      log.info('[OpenClaw] 收到 challenge');

      const connectId = crypto.randomUUID();
      this.ws.send(JSON.stringify({
        type: 'req', id: connectId, method: 'connect',
        params: {
          minProtocol: 3, maxProtocol: 4,
          client: {
            id: 'gateway-client', displayName: 'dfx-ops-console',
            version: '1.0.0', platform: process.platform || 'linux',
            mode: 'backend', instanceId: crypto.randomUUID()
          },
          auth: { token: this.authToken },
          role: 'operator',
          scopes: ['operator.admin', 'operator.read', 'operator.write']
        }
      }));

      this.pendingRequests.set(connectId, {
        resolve: () => {
          log.info('[OpenClaw] connect 成功');
          clearTimeout(ctx.timer);
          ctx.settle(null, true);
        },
        reject: (err) => {
          clearTimeout(ctx.timer);
          ctx.settle(err);
        },
        timeout: setTimeout(() => {
          if (this.pendingRequests.has(connectId)) {
            this.pendingRequests.delete(connectId);
            ctx.settle(new Error('connect timeout'));
          }
        }, 25000)
      });
      return;
    }

    // 流式 chat 事件
    if (msg.type === 'event') {
      const evt = msg.event;
      const payload = msg.payload || {};

      const sessionKey = payload.sessionKey ||
        ([...this.chatSessions.entries()].find(([, s]) => s.requestId === msg.requestId)?.[0]) ||
        ([...this.chatSessions.entries()].find(([, s]) => s.requestId === msg.id)?.[0]) ||
        null;
      const session = sessionKey ? this.chatSessions.get(sessionKey) : null;

      if (!session) return;

      if (evt === 'agent') {
        const data = payload.data || {};
        if (data.delta) { session.content += data.delta; session.onStream?.(data.delta); }
        if (data.text) session.content = data.text;
        if (data.phase === 'end') {
          session.done = true;
          clearTimeout(session.timeout);
          session.resolve({ content: session.content });
          this.chatSessions.delete(sessionKey);
        }
        return;
      }

      if (evt === 'chat.reply') {
        const text = payload.reply?.content?.[0]?.text || '';
        if (text) { session.content = text; session.onStream?.(text); }
        return;
      }

      if (evt === 'chat.done') {
        const text = payload.reply?.content?.[0]?.text || payload.reply?.text || '';
        if (text) session.content = text;
        session.done = true;
        clearTimeout(session.timeout);
        session.resolve({ content: session.content });
        this.chatSessions.delete(sessionKey);
        return;
      }

      if (evt === 'chat' && msg.state === 'final') {
        const text = msg.message?.content?.[0]?.text || '';
        if (text && !session.done) { session.content = text; session.onStream?.(text); }
        return;
      }

      if (evt === 'tick' || evt === 'health') return;
      return;
    }

    // 响应帧（chat.send 的返回）
    if (msg.type === 'res' && msg.id) {
      const pending = this.pendingRequests.get(msg.id);
      if (pending) {
        this.pendingRequests.delete(msg.id);
        if (pending.timeout) clearTimeout(pending.timeout);
        if (msg.ok) pending.resolve(msg.payload);
        else pending.reject(new Error(msg.error?.message || 'error'));
      }
    }
  }

  sendRequest(method, params, timeoutMs = 120000) {
    const id = crypto.randomUUID();
    const promise = new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        reject(new Error('WebSocket 未连接'));
        return;
      }

      const frame = { type: 'req', id, method, params };
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`${method} timeout`));
      }, timeoutMs);

      this.pendingRequests.set(id, { resolve, reject, timeout });
      this.ws.send(JSON.stringify(frame));
    });
    return { id, promise };
  }

  destroy() {
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.pendingRequests.forEach((p) => p.reject(new Error('连接已销毁')));
    this.pendingRequests.clear();
    this.chatSessions.forEach((s) => { clearTimeout(s.timeout); s.reject?.(new Error('连接已销毁')); });
    this.chatSessions.clear();
  }
}

async function chat(options) {
  const { user, message, agentId, stream, onStream, baseUrl, hookToken } = options;
  const aiConfig = getConfig();

  // 优先用传入的 config，其次用 userId 对应的配置
  const targetBaseUrl = baseUrl || aiConfig.openclaw?.base_url || '';
  const targetHookToken = hookToken || aiConfig.openclaw?.hook_token || '';
  const targetAgent = agentId || aiConfig.openclaw?.default_agent || 'personal';

  if (!targetBaseUrl || !targetHookToken) {
    throw new Error('请先配置 OpenClaw 服务地址和认证 Token');
  }

  // 把 user 工号塞进 sessionKey，让 OpenClaw 后端通过 sessionKey 携带归属信息
  // （后端 chat.send schema 拒绝 sender 字段，只能借道 sessionKey）
  const sessionKey = `agent:${targetAgent}:user:${user || 'anon'}`;

  log.info(`[OpenClaw] chat: agent=${targetAgent} user=${user} configKey=${targetBaseUrl}|${targetHookToken ? '(token已设置)' : '(无token)'}`);

  // 获取或创建该配置的连接（连接池保证同配置共用连接）
  const configKey = `${targetBaseUrl}|${targetHookToken}`;
  const conn = await getOrCreateConnection(configKey, targetBaseUrl, targetHookToken);

  // 创建 session 状态
  const session = {
    resolve: null, reject: null,
    onStream: onStream || null,
    content: '', done: false,
    timeout: null, requestId: null
  };
  // 同一 agent+user 并发时，后到的请求会覆盖 Map 里同一个 key。被顶替的旧会话
  // 既等不到 90s 兜底（兜底里 get(sessionKey) 拿到的是新会话，s === session 不成立），
  // 也扫不到 WS 关闭/destroy（它们只遍历 Map 中现存的会话），于是先发起的请求永久挂起。
  // 这里按同样的语义先把它结算掉。
  const prev = conn.chatSessions.get(sessionKey);
  if (prev && !prev.done) {
    prev.done = true;
    if (prev.timeout) clearTimeout(prev.timeout);
    try { prev.resolve({ content: prev.content }); } catch (_) { /* ignore */ }
  }
  conn.chatSessions.set(sessionKey, session);

  const chatPromise = new Promise((res, rej) => { session.resolve = res; session.reject = rej; });
  session.timeout = setTimeout(() => {
    const s = conn.chatSessions.get(sessionKey);
    if (s === session && !s.done) {
      s.done = true;
      s.resolve({ content: s.content });
      conn.chatSessions.delete(sessionKey);
    }
  }, 90000);

  try {
    const sendResult = conn.sendRequest('chat.send', {
      sessionKey, message,
      idempotencyKey: crypto.randomUUID()
    });
    session.requestId = sendResult.id;
    const result = await sendResult.promise;

    log.info(`[OpenClaw] chat.send status: ${result?.status}`);
    const reply = await chatPromise;
    return { success: true, content: reply.content, streamed: stream !== false };

  } catch (err) {
    log.error(`[OpenClaw] chat 失败: ${err.message}`);
    throw err;
  } finally {
    clearTimeout(session.timeout);
    conn.chatSessions.delete(sessionKey);
  }
}

function getAgents() {
  const c = getConfig();
  if (!c || !c.agents) return [];
  return Object.entries(c.agents).map(([id, info]) => ({
    id, name: info.name || id, description: info.description || '',
    backend: info.backend || null
  }));
}

module.exports = { init, reload, getConfig, updateConfig, chat, getAgents, setUserConfig, getUserConfig, getUserConfigKey };