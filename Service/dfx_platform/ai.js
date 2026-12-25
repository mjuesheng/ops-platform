/**
 * AI 运维助手 API 模块
 * 提供 AI 聊天接口，支持会话隔离
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const logger = require('../utils/logger');
const log = logger.createLogger('ai');
const { getCurrentUser } = require('../api_server/modules/auth');
const cfg = require('../../config');
const workspaceAgent = require('./workspace_agent');
const productScope = require('./ai-product-scope');
const { productCodes } = require('../api_server/modules/product-codes');

// OpenClaw 服务
let openclaw = null;
// CSC 服务
let cscService = null;
let localCscService = null;
let dbPool = null;
// shenma（CoStrict 云平台）绑定模块
let shenma = null;

/**
 * 初始化模块
 */
function init(db) {
  const configPath = path.join(__dirname, '../../config/ai.yaml');
  dbPool = db;
  openclaw = require('../export_service/openclaw');
  openclaw.init(configPath);
  cscService = require('../export_service/csc');
  localCscService = require('../export_service/local_csc');
  shenma = require('./shenma');
  // 工作区绑定决定对话用哪个 agent（指定 workspace_id 时生效）
  workspaceAgent.init(db);

  return { router, registerWebSocket };
}

/**
 * 把这次对话实际用的会话 id 记到结果行上。
 *
 * 巡检下发在本地 backend 下由设备侧建会话，平台只拿到一个 sessionId。
 * 不记下来的话 `testclaw_results_new.codex_thread_id` 永远是空，审核阶段
 * 找不到原会话只能新建，列表的「AI 会话」也会被新会话覆盖。
 * 写失败不影响本次对话：会话已经跑起来了，记不得只是后续复用不到。
 */
async function bindThreadToTask(taskId, sessionId, product) {
  if (!taskId || !sessionId || !dbPool) return;
  try {
    await dbPool.query(
        `UPDATE testclaw_results_new SET codex_thread_id = ?
          WHERE result_id = ? AND (codex_thread_id IS NULL OR codex_thread_id = '')`
        + (product ? ' AND platform_product_code=?' : ''),
        product ? [sessionId, taskId, product] : [sessionId, taskId]);
  } catch (e) {
    log.warn(`[AI] 会话 id 回写失败 task=${taskId} session=${sessionId}: ${e.message}`);
  }
}

/**
 * 注册 WebSocket 端点到 HTTP Server（需要在 app.listen() 之后调用）
 * 前端 WS 连接路径: /api/ai/ws?base_url=...&hook_token=...
 */
function registerWebSocket(server) {
  const { WebSocketServer } = require('ws');
  const wss = new WebSocketServer({ noServer: true });

  wss.on('connection', (ws, request) => {
    log.info('[AI WS] 前端连接已建立');
    ws.send(JSON.stringify({ type: 'event', event: 'connected' }));

    ws.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'chat') {
          const { base_url: baseUrl, hook_token: hookToken, agent_id: agentId, message } = msg;
          if (!baseUrl || !hookToken || !message) {
            ws.send(JSON.stringify({ type: 'error', message: '缺少参数' }));
            return;
          }

          const user = request.productCode ? productScope.scopedUser(getClientUser(request), request.productCode)
            : getClientUser({ headers: {}, socket: ws._socket || {}, connection: {} });
          log.info(`[AI WS] 收到消息: ${message.substring(0, 50)}...`);

          const result = await openclaw.chat({
            user,
            message,
            agentId,
            stream: false,
            baseUrl,
            hookToken
          });

          ws.send(JSON.stringify({ type: 'response', content: result.content }));
        }
      } catch (err) {
        log.error(`[AI WS] 处理失败: ${err.message}`);
        ws.send(JSON.stringify({ type: 'error', message: err.message }));
      }
    });

    ws.on('close', () => log.info('[AI WS] 前端连接已关闭'));
    ws.on('error', (err) => log.error(`[AI WS] 错误: ${err.message}`));
  });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (url.pathname === '/api/ai/ws') {
      const selected = url.searchParams.getAll('platform_product');
      if (selected.length > 1 || (selected.length && selected[0] !== 'all' && !productCodes.includes(selected[0]))) {
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        return;
      }
      request.productCode = selected[0] === 'all' ? null : selected[0] || null;
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  log.info('[AI WS] WebSocket 代理已注册到 /api/ai/ws');
}

/**
 * 获取客户端标识（用于会话隔离）
 * 优先使用工号，获取不到时回退到 IP 地址
 */
function getClientUser(req) {
  // 优先尝试从 cookie 获取工号
  try {
    const { getCurrentUser } = require('../api_server/modules/auth');
    const userInfo = getCurrentUser(req);
    if (userInfo && (userInfo.userid || userInfo.name)) {
      return userInfo.userid || userInfo.name;
    }
  } catch (_) { /* auth 模块未初始化或无法获取用户信息 */ }

  // 获取不到工号时回退到 IP
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim()
    || req.headers['x-real-ip']
    || req.connection?.remoteAddress
    || req.socket?.remoteAddress
    || 'unknown';

  // 处理 IPv6 格式的 IPv4 地址 (::ffff:198.51.100.160)
  const cleanIp = ip.replace(/^::ffff:/, '');

  return cleanIp;
}

// ==================== AI 聊天接口 ====================

/**
 * 发送消息到 AI 助手
 * POST /api/ai/chat
 */
router.post('/api/ai/chat', async (req, res) => {
  try {
    const { message, agent_id, stream, base_url, hook_token, backend, cloud_ip, cloud_password,
            plugin_path, session_id, task_id, workspace_id } = req.body;

    if (!message) {
      return res.status(400).json({ error: '消息内容不能为空' });
    }

    // 指定了工作区 → 用这个工作区**模板**的 agent 名与技能组（公共配置）。
    // 机器维度看**当前用户**在它上面的运行时：没初始化就不许跑。
    // 未指定则沿用请求里的 agent_id，保持老的 SSH 调用方式不变。
    let effectiveAgentId = agent_id;
    let workspaceSkills = null;
    if (workspace_id) {
      const u = getCurrentUser(req);
      const empId = u && (u.userid || u.name || u.username);
      const ws = await workspaceAgent.resolve(workspace_id, empId ? String(empId) : null);
      if (!ws) {
        return res.status(404).json({ error: `工作区不存在: ${workspace_id}` });
      }
      if (!ws.ready) {
        const rt = ws.my_runtime || {};
        return res.status(409).json({
          error: '你还没有在自己的执行机上初始化这个工作区',
          detail: {
            init_status: rt.init_status || 'uninitialized',
            init_error: rt.init_error || null,
            hint: '在设置页「工作区 Agent」里，对该工作区点「在我的执行机上初始化」',
          },
        });
      }
      effectiveAgentId = ws.name;
      workspaceSkills = ws.skills;
    }
    const agentCfg = (cfg.loadAiConfig().agents || {})[effectiveAgentId] || {};
    const effectiveBackend = backend || agentCfg.backend || null;

    const user = getClientUser(req);
    const remoteCsc = effectiveBackend === 'csc' || effectiveAgentId === 'csc_assistant';
    const backendKey = productScope.assistantBackend(remoteCsc, cloud_ip);
    if (req.productCode) {
      if (task_id && !await productScope.taskInProduct(dbPool, task_id, req.productCode)) {
        return res.status(404).json({ error: '当前产品没有该任务' });
      }
      if (session_id && (remoteCsc || effectiveBackend === 'local_csc')) {
        const owners = await productScope.sessionEvidence(dbPool, user, backendKey);
        if (owners.get(session_id) !== req.productCode) return res.status(404).json({ error: '当前产品没有该会话' });
      }
    }
    async function remember(result) {
      if (result.success !== false) await productScope.recordSession(dbPool, user, backendKey, result.sessionId, req.productCode);
    }

    // 如果带有 task_id，附加到消息末尾，让 AI Agent 在推送报告时回传
    let actualMessage = message;
    if (task_id) {
      actualMessage += `\n\ntask_id: ${task_id}`;
    }

    // CSC 分流：backend==='csc' 或 agent_id==='csc_assistant'
    if (remoteCsc) {
      if (!cloud_ip || !cloud_password || !plugin_path) {
        return res.status(400).json({ error: '缺少 CSC 配置（cloud_ip, cloud_password, plugin_path）' });
      }

      log.info(`[CSC聊天] 用户 ${user} 发送消息 (prompt 长度: ${actualMessage.length}, session: ${session_id || 'new'})`);

      if (stream === true) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        try {
          const result = await cscService.chat({
            cloudIp: cloud_ip,
            cloudPassword: cloud_password,
            pluginPath: plugin_path,
            prompt: actualMessage,
            sessionId: session_id || null,
            onStream: (content) => {
              res.write(`data: ${JSON.stringify({ content })}\n\n`);
            }
          });

          await remember(result);
          res.write(`data: ${JSON.stringify({ done: true, session_id: result.sessionId || null })}\n\n`);
          res.end();
        } catch (err) {
          log.error(`[CSC聊天] 流式响应失败: ${err.message}`);
          res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
          res.end();
        }
      } else {
        try {
          const result = await cscService.chat({
            cloudIp: cloud_ip,
            cloudPassword: cloud_password,
            pluginPath: plugin_path,
            prompt: actualMessage,
            sessionId: session_id || null,
            onStream: null
          });
          await remember(result);
          res.json({ success: result.success, content: result.content, user, session_id: result.sessionId || null });
        } catch (err) {
          res.status(500).json({ error: err.message });
        }
      }
      return;
    }

    // 本地 csc 分流：backend==='local_csc'
    if (effectiveBackend === 'local_csc') {
      log.info(`[本地CSC] 用户 ${user} 发送消息 (prompt 长度: ${actualMessage.length}, session: ${session_id || 'new'})`);

      // 按这次要用的技能准备本机技能目录（csc 只在启动时读一次）。
      // 指定了工作区就用它的技能组；否则回退到老 agent 的声明。
      prepareLocalAgentSkills(workspaceSkills || effectiveAgentId);

      if (stream === true) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        try {
          const result = await localCscService.chat({
            prompt: actualMessage,
            sessionId: session_id || null,
            user,
            onStream: (content) => {
              res.write(`data: ${JSON.stringify({ content })}\n\n`);
            }
          });
          await remember(result);
          await bindThreadToTask(task_id, result.sessionId, req.productCode);
          res.write(`data: ${JSON.stringify({ done: true, session_id: result.sessionId || null })}\n\n`);
          res.end();
        } catch (err) {
          log.error(`[本地CSC] 流式响应失败: ${err.message}`);
          res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
          res.end();
        }
      } else {
        try {
          const result = await localCscService.chat({
            prompt: actualMessage,
            sessionId: session_id || null,
            user,
            onStream: null
          });
          // 巡检/下发用的是平台建的会话，必须当场把会话 id 记到结果上。
          // 以前这里拿到 sessionId 只回给调用方，没人落库，于是
          // testclaw_results_new.codex_thread_id 一直是空——审核时找不到
          // 运维会话，只能新建一个，列表的「AI 会话」也就指向了审核会话。
          await remember(result);
          await bindThreadToTask(task_id, result.sessionId, req.productCode);
          res.json({ success: result.success, content: result.content, user, session_id: result.sessionId || null });
        } catch (err) {
          res.status(500).json({ error: err.message });
        }
      }
      return;
    }

    // OpenClaw 路径
    if (!base_url || !hook_token) {
      return res.status(400).json({ error: '请先在设置页面配置 OpenClaw 服务地址和认证 Token' });
    }

    // 获取客户端标识（用于会话隔离）
    const upstreamUser = productScope.scopedUser(user, req.productCode);

    log.info(`[AI聊天] 用户 ${user} 发送消息: ${actualMessage.substring(0, 100)}...`);

    // 检查是否需要流式响应
    if (stream === true) {
      // 流式响应
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');

      try {
        const result = await openclaw.chat({
          user: upstreamUser,
          message: actualMessage,
          agentId: agent_id,
          stream: true,
          baseUrl: base_url,
          hookToken: hook_token,
          onStream: (content) => {
            res.write(`data: ${JSON.stringify({ content })}\n\n`);
          }
        });

        // 等 agent 真正结束后再发送 done，避免提前关闭导致后续输出丢失
        res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        res.end();
      } catch (err) {
        log.error(`[AI聊天] 流式响应失败: ${err.message}`);
        res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
        res.end();
      }
    } else {
      // 非流式响应
      const result = await openclaw.chat({
        user: upstreamUser,
        message: actualMessage,
        agentId: agent_id,
        stream: false,
        baseUrl: base_url,
        hookToken: hook_token
      });

      res.json({
        success: true,
        content: result.content,
        user: user
      });
    }
  } catch (error) {
    log.error(`[AI聊天] 处理失败: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 测试 CSC 连接（SSH + csc 可用性）
 * POST /api/ai/csc/test
 */
/**
 * 仅验证 SSH 连通性（不跑 cs-bridge）。
 * POST /api/ai/csc/ssh-check
 * body: { cloud_ip, cloud_password }
 *
 * 与 /api/ai/csc/test 的区别：那个是"老 SSH 调用方式"能不能跑通
 * （还要 plugin_dir、还会执行 cs-bridge 起模型），本接口只回答
 * "这台机器能不能用 root 密码登录进去"，顺带报告 cs-bridge/csc 是否存在。
 */
router.post('/api/ai/csc/ssh-check', async (req, res) => {
  try {
    const { cloud_ip, cloud_password } = req.body || {};
    if (!cloud_ip || !cloud_password) {
      return res.status(400).json({ ok: false, error: '缺少 cloud_ip 或 cloud_password' });
    }
    const { execCommand } = require('../api_server/modules/ssh');
    const { CS_CLOUD_BIN } = require('./costrict_paths');
    const timeoutMs = cfg.loadShenmaConfig().ssh_timeout_ms;
    const startedAt = Date.now();
    const r = await execCommand(
      cloud_ip, 'root', cloud_password,
      'echo ok;'
      // 定位规则见 costrict_paths（PATH 优先，兜底 /config/.costrict/bin）
      + ` if [ -x ${CS_CLOUD_BIN} ];`
      + ' then echo bridge_present; else echo bridge_absent; fi;'
      + ' command -v csc >/dev/null 2>&1 && echo csc_present || echo csc_absent',
      22, timeoutMs);
    const elapsedMs = Date.now() - startedAt;
    if (r.code !== 0) {
      const msg = String(r.error || r.output || '').trim();
      const friendly = /permission denied|authentication/i.test(msg)
        ? 'SSH 认证失败，请检查 root 密码'
        : /timed out|timeout/i.test(msg)
          ? 'SSH 连接超时，请检查 IP 与网络可达性'
          : /refused/i.test(msg) ? 'SSH 端口不可达（22 被拒绝），请检查 sshd' : (msg || `退出码 ${r.code}`);
      return res.status(502).json({ ok: false, error: friendly, elapsed_ms: elapsedMs });
    }
    log.info(`[CSC] ssh-check ${cloud_ip} ok (${elapsedMs}ms)`);
    res.json({
      ok: true,
      elapsed_ms: elapsedMs,
      bridge_installed: /bridge_present/.test(r.output || ''),
      // 兼容旧调用方：csc 只是 CoStrict CLI，新流程不要求安装
      csc_installed: /csc_present/.test(r.output || ''),
    });
  } catch (e) {
    const msg = e.message || '';
    const friendly = /ENOENT/.test(msg) ? '平台侧未安装 sshpass'
      : /timed out|timeout/i.test(msg) ? 'SSH 连接超时，请检查 IP 与网络可达性'
        : msg;
    res.status(502).json({ ok: false, error: friendly });
  }
});

/**
 * POST /api/ai/csc/check — CSC 执行机基础配置的体检
 * body: { cloud_ip, cloud_password }
 *
 * 三个检查**各自独立**给结果，互不覆盖：
 *   ssh    —— 能不能用 root + 密码登进去
 *   bridge —— 机器上有没有 cs-bridge（实体是 ~/.costrict/bin/cs-cloud）
 *   codex  —— 机器上有没有 codex（工作区就是靠 codex 跑会话的）
 *
 * 注意：csc 是 CoStrict CLI，cs-bridge 是独立的桥接层，两者不是同一个组件。
 * 新版流程不要求装 csc，所以这里检查 bridge，而不是 csc。
 *
 * 为什么不能串成一条链：SSH 一断，原来只回一个"连接失败"，
 * 用户就不知道到底是密码错、还是机器上什么都没装。这里即使 SSH 失败，
 * 后面两项也照样返回 ok=false + 原因（"无法检查，SSH 未连通"），
 * 页面三项分开展示，一眼看出是哪一环。
 *
 * 只做探测，不安装、不改配置、不返回密码。
 */
router.post('/api/ai/csc/check', async (req, res) => {
  const { cloud_ip, cloud_password } = req.body || {};
  const ip = String(cloud_ip || '').trim();
  const pwd = String(cloud_password || '');
  const checks = {
    ssh: { ok: false, label: 'SSH 连通', detail: null, elapsed_ms: null },
    bridge: { ok: false, label: 'cs-bridge', detail: null, version: null, path: null },
    codex: {
      ok: false, label: 'codex 客户端', detail: null, version: null, path: null,
      latest_version: null, up_to_date: null,
      // 多份 codex 一致性：一台机器上可能同时存在平台升级写的那份、
      // .bashrc 置顶的那份、daemon 实际跑的那份，版本一旦不同就会「升级了却不生效」
      candidates: [], consistent: null,
    },
  };
  if (!ip) {
    checks.ssh.detail = '缺少执行机 IP';
    checks.bridge.detail = '无法检查，未填 IP';
    checks.codex.detail = '无法检查，未填 IP';
    return res.status(400).json({ ok: false, error: '缺少 cloud_ip', ip, checks });
  }
  if (!pwd) {
    checks.ssh.detail = '缺少 SSH 密码';
    checks.bridge.detail = '无法检查，未填密码';
    checks.codex.detail = '无法检查，未填密码';
    return res.status(400).json({ ok: false, error: '缺少 cloud_password', ip, checks });
  }

  const { execCommand } = require('../api_server/modules/ssh');
  const skillSync = require('./skill_sync');
const { CS_CLOUD_BIN } = require('./costrict_paths');
  const sshTimeout = cfg.loadShenmaConfig().ssh_timeout_ms;

  // ① SSH：一条最轻的命令
  const startedAt = Date.now();
  let sshOk = false;
  try {
    const r = await execCommand(ip, 'root', pwd, 'echo ok', 22, sshTimeout);
    sshOk = r.code === 0 && /ok/.test(r.output || '');
    checks.ssh.ok = sshOk;
    checks.ssh.elapsed_ms = Date.now() - startedAt;
    if (!sshOk) {
      // sshpass 用 -p 传密码时不把 ssh 的 stderr 透出来，密码错只留一个退出码 5。
      // 光甩"退出码 5"等于没说，所以按退出码补一句能读懂的原因。
      const msg = String(r.error || r.output || '').trim();
      checks.ssh.detail = /permission denied|authentication/i.test(msg)
        ? '认证失败，请检查 root 密码'
        : /timed out|timeout/i.test(msg) ? '连接超时，请检查 IP 与网络可达性'
          : /refused/i.test(msg) ? '端口不可达（22 被拒绝），请检查 sshd'
            : r.code === 5 ? '认证失败（密码不正确，或机器不允许 root 密码登录）'
              : r.code === 6 ? '目标主机地址解析失败'
                : r.code === 255 ? 'SSH 连接失败（网络不可达或端口被拒绝）'
                  : msg || `SSH 失败，退出码 ${r.code}`;
    }
  } catch (e) {
    const msg = e.message || '';
    checks.ssh.detail = /ENOENT/.test(msg) ? '平台侧未安装 sshpass' : (msg || 'SSH 执行失败');
  }

  // ② cs-bridge：SSH 通才探；不通就明说"没查"，不编一个结论
  if (sshOk) {
    try {
      // 与 codex 同一套判定：进交互 shell 按名字查（对齐运维手工登录的环境）
      const bins = await skillSync.locateBins(ip, pwd, ['cs-cloud']);
      checks.bridge.path = bins['cs-cloud'] || null;
      if (!checks.bridge.path) {
        // 刚装完还没重新登录时，登录 PATH 可能还没生效；按 costrict_paths 的候选落点兜底
        const r = await execCommand(ip, 'root', pwd,
          `p=${CS_CLOUD_BIN}; if [ -x "$p" ]; then echo "$p"; fi`,
          22, sshTimeout);
        checks.bridge.path = String(r.output || '').trim() || null;
      }
      checks.bridge.ok = !!checks.bridge.path;
      if (checks.bridge.ok) {
        const r = await execCommand(ip, 'root', pwd,
          `'${checks.bridge.path}' version 2>&1 | head -8`, 22, sshTimeout);
        // cs-cloud 的输出带 ANSI 颜色，先剥掉再取版本
        const plain = String(r.output || '').replace(/\x1b\[[0-9;]*m/g, '');
        const vm = /version:\s*(\d+\.\d+[0-9.\w-]*)/.exec(plain);
        checks.bridge.version = vm ? vm[1] : null;
      } else {
        checks.bridge.detail = '机器上没找到 cs-bridge（~/.costrict/bin/cs-cloud），需要先安装';
      }
    } catch (e) {
      checks.bridge.detail = `检查失败：${e.message}`;
    }
  } else {
    checks.bridge.detail = '无法检查，SSH 未连通';
  }

  // ③ codex：与技能同步共用 probeTools（判定口径一致）
  if (sshOk) {
    try {
      const t = await skillSync.probeTools(ip, pwd);
      checks.codex.ok = !!(t.codex && t.codex.installed);
      checks.codex.version = (t.codex && t.codex.version) || null;
      checks.codex.path = (t.codex && t.codex.path) || null;
      if (!checks.codex.ok) {
        checks.codex.detail = '机器上没找到 codex 命令（CoStrict 客户端未安装？）';
      } else {
        // 最新版本以内网制品库实际发布的为准，而不是公网 npm（npm 更新、制品库没有）
        const setup = require('./csc_executor_setup');
        let latest = null;
        try {
          const r = await execCommand(ip, 'root', pwd, setup.LATEST_ARTIFACT_CMD, 22, sshTimeout);
          const out = String(r.output || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
          latest = /^\d+\.\d+\.\d+$/.test(out) ? out : null;
        } catch (e) {
          latest = null;
        }
        const outdated = setup.isVersionOutdated(checks.codex.version, latest);
        checks.codex.latest_version = latest;
        checks.codex.up_to_date = outdated == null ? null : !outdated;
        if (outdated) {
          checks.codex.detail = `当前 v${checks.codex.version}，最新 v${latest}，建议升级`;
        }

        // 多份落点一致性：只读探测，不修任何东西。不一致时给警告，不阻断。
        try {
          const list = await skillSync.probeCodexCandidates(ip, pwd);
          checks.codex.candidates = list;
          const versions = [...new Set(list.map(x => x.version || 'unknown'))];
          checks.codex.consistent = versions.length <= 1;
          if (!checks.codex.consistent) {
            const brief = list.map(x => `v${x.version || '?'} ${x.path}`).join('；');
            const prev = checks.codex.detail ? checks.codex.detail + '。' : '';
            checks.codex.detail = `${prev}检测到 ${list.length} 份 codex 版本不一致：${brief}。`
              + '平台升级只更新安装根下那份，其余（尤其 daemon 实际启动的那份）不会跟着变，'
              + '会出现「体检显示已升级、实际仍跑旧版本」';
          }
        } catch (e) {
          checks.codex.candidates = [];
          checks.codex.consistent = null;
        }
      }
    } catch (e) {
      checks.codex.detail = `检查失败：${e.message}`;
    }
  } else {
    checks.codex.detail = '无法检查，SSH 未连通';
  }

  const allOk = Object.values(checks).every(c => c.ok);
  log.info(`[CSC] check ${ip} ssh=${checks.ssh.ok} bridge=${checks.bridge.ok} codex=${checks.codex.ok}`);
  res.json({ ok: allOk, ip, checks });
});

/**
 * POST /api/ai/csc/setup — 一键安装 cs-bridge + codex
 * body: { cloud_ip, cloud_password }
 *
 * 立即返回 session（不阻塞），后续用 GET /api/ai/csc/setup/:sid 轮询进度。
 * 密码只用于本次会话的命令执行，不落库、不回传。
 * 需要在浏览器点登录链接的一步：session 里带 login_url，点完自动继续。
 */
router.post('/api/ai/csc/setup', async (req, res) => {
  const { cloud_ip, cloud_password } = req.body || {};
  const ip = String(cloud_ip || '').trim();
  const pwd = String(cloud_password || '');
  if (!ip) return res.status(400).json({ ok: false, error: '缺少 cloud_ip' });
  if (!pwd) return res.status(400).json({ ok: false, error: '缺少 cloud_password' });

  const { execCommand } = require('../api_server/modules/ssh');
  const setup = require('./csc_executor_setup');
  try {
    const s = await setup.startInstall({
        host: ip, password: pwd, execCommand,
        // cs-bridge / codex 装完立即刷新执行机信息，页面不用再手动初始化
        onFinish: () => workspaceAgent.refreshRuntimeToolsByIp(ip, pwd).catch(e => {
            log.warn(`[CSC-SETUP] ${ip} 刷新执行机版本失败: ${e.message}`);
        }),
    });
    log.info(`[CSC-SETUP] 已启动 ${ip} session=${s.id}`);
    res.json({ ok: true, ip, session: setup.snapshot(s) });
  } catch (e) {
    log.error(`[CSC-SETUP] 启动失败 ${ip}: ${e.message}`);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/ai/csc/models — 查执行机上可用模型
 * body: { cloud_ip, cloud_password }
 * 读 /root/.costrict/cs-bridge/codex/model-catalog.json（csc cloud upgrade 下发）。
 * 未装 csc 时 ok=false，前端提示先安装。
 */
router.post('/api/ai/csc/models', async (req, res) => {
  const { cloud_ip, cloud_password } = req.body || {};
  const ip = String(cloud_ip || '').trim();
  const pwd = String(cloud_password || '');
  if (!ip) return res.status(400).json({ ok: false, error: '缺少 cloud_ip' });
  if (!pwd) return res.status(400).json({ ok: false, error: '缺少 cloud_password' });
  const { execCommand } = require('../api_server/modules/ssh');
  const setup = require('./csc_executor_setup');
  try {
    const r = await setup.listModels({ host: ip, password: pwd, execCommand });
    res.json({ ok: true, ip, ...r });
  } catch (e) {
    log.error(`[CSC] 读取模型清单失败 ${ip}: ${e.message}`);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * POST /api/ai/csc/setup/:sid/model — 安装完成后选定默认模型
 * body: { model, cloud_password }
 *
 * 模型清单要等 csc cloud 起来后才下发，所以选择放在流程最后：
 * 安装跑到 waiting_model 停下，前端用 session.models 渲染下拉，
 * 选完回传这里落 config.toml。
 */
router.post('/api/ai/csc/setup/:sid/model', async (req, res) => {
  const { model, cloud_password } = req.body || {};
  const pwd = String(cloud_password || '');
  if (!pwd) return res.status(400).json({ ok: false, error: '缺少 cloud_password' });
  const { execCommand } = require('../api_server/modules/ssh');
  const setup = require('./csc_executor_setup');
  try {
    const r = await setup.applyModel({
      sessionId: req.params.sid, model, password: pwd, execCommand,
    });
    if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
    res.json({ ok: true, session: r.session });
  } catch (e) {
    log.error(`[CSC-SETUP] 应用模型失败: ${e.message}`);
    res.status(500).json({ ok: false, error: e.message });
  }
});

/**
 * GET /api/ai/csc/setup/:sid — 查安装进度
 * 返回逐步状态 + 登录链接 + 是否结束。
 */
router.get('/api/ai/csc/setup/:sid', (req, res) => {
  const setup = require('./csc_executor_setup');
  const s = setup.getSession(req.params.sid);
  if (!s) return res.status(404).json({ ok: false, error: '会话不存在或已过期' });
  res.json({ ok: true, session: setup.snapshot(s) });
});

router.post('/api/ai/csc/test', async (req, res) => {
  try {
    const { cloud_ip, cloud_password, plugin_path } = req.body;
    if (!cloud_ip || !cloud_password || !plugin_path) {
      return res.status(400).json({ error: '缺少 cloud_ip、cloud_password 或 plugin_path' });
    }
    const result = await cscService.testConnection(cloud_ip, cloud_password, plugin_path);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * 平台内置助手：把 agent 声明的技能同步到本机 csc 的技能目录。
 *
 * 缺技能**不阻断对话**——只是这次用不到该技能，对话本身仍然可用。
 * 返回 `missing` 方便调用方在响应里提示。
 */
function prepareLocalAgentSkills(agentIdOrSkills) {
  try {
    // 工作区场景直接传技能数组；老调用方式传 agent id
    const names = Array.isArray(agentIdOrSkills)
      ? agentIdOrSkills
      : cfg.getAgentSkillNames(agentIdOrSkills || 'platform_builtin');
    if (!names.length) return null;
    const r = localCscService.syncAgentSkills(names);
    if (r.missing.length) {
      log.warn(`[本地CSC] 技能未在本机安装: ${r.missing.join(',')}（目录 ${r.dir}）`);
    }
    return r;
  } catch (e) {
    log.warn(`[本地CSC] 技能准备失败: ${e.message}`);
    return null;
  }
}

/**
 * 老助手的展示形状。技能**不在这里**——技能属于「工作区 agent」，
 * 见 /api/workspace-agents。老助手只保留名字/描述/后端。
 */
function sanitizeAgents(agents) {
  const out = {};
  for (const [id, info] of Object.entries(agents || {})) {
    out[id] = {
      name: info.name || id,
      description: info.description || '',
      backend: info.backend || null,
    };
  }
  return out;
}

/**
 * 获取可用的 Agent 列表
 * GET /api/ai/agents
 */
router.get('/api/ai/agents', (req, res) => {
  try {
    const agents = openclaw.getAgents();
    res.json({ agents });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取 AI 配置
 * GET /api/ai/config
 */
router.get('/api/ai/config', async (req, res) => {
  try {
    const config = openclaw.getConfig();
    if (!config) {
      return res.status(404).json({ error: 'AI 配置未加载' });
    }

    // 从 user_config 读取当前用户的 CSC 配置与默认 Agent
    let cscConfig = { cloud_ip: '', cloud_password: '', plugin_dir: '' };
    let userDefaultAgent = '';
    try {
      const currentUser = getCurrentUser(req);
      // 工号是 userid；name 是显示名，不能当标识用
      const employeeId = currentUser?.userid || currentUser?.name;
      if (employeeId) {
        const [rows] = await dbPool.query(`SELECT config_value FROM user_config WHERE employee_id = ?`, [employeeId]);
        if (rows.length > 0) {
          const parsed = JSON.parse(rows[0].config_value);
          cscConfig = {
            cloud_ip: parsed.csc_cloud_ip || '',
            cloud_password: parsed.csc_cloud_password || '',
            plugin_dir: parsed.csc_plugin_dir || ''
          };
          if (typeof parsed.default_agent === 'string') userDefaultAgent = parsed.default_agent;
        }
      }
    } catch (_) {}

    // 读取该用户的工作区绑定概况（脱敏，不含 token/lk_key）。
    // 前端已改读 `/api/workspace-agents`，这里保留字段是给旧调用方兼容用的。
    let cscRuntimes = [];
    try {
      const currentUser = getCurrentUser(req);
      const employeeId = currentUser?.userid || currentUser?.name;
      if (employeeId && shenma) {
        const rows = await shenma.getRuntimes(dbPool, employeeId);
        cscRuntimes = rows.map(r => ({
          workspace_agent_id: r.workspace_agent_id,
          workspace_name: r.agent_name || r.workspace_name,
          cloud_ip: r.cloud_ip,
          daemon_id: r.daemon_id,
          device_id: r.device_id,
          workspace_id: r.workspace_id,
          workspace_path: r.workspace_path,
          init_status: r.init_status,
          init_error: r.init_error,
          last_init_at: r.last_init_at,
          token_expiry_at: r.token_expiry_at
        }));
      }
    } catch (err) {
      log.warn(`[AI配置] 读取工作区绑定的过期状态失败: ${err.message}`);
    }

    // 返回安全配置（包含 hook_token 以便页面配置）
    const safeConfig = {
      openclaw: {
        base_url: config.openclaw?.base_url || '',
        hook_token: config.openclaw?.hook_token || '',
        default_agent: userDefaultAgent || config.openclaw?.default_agent || ''
      },
      csc: cscConfig,
      csc_runtime: cscRuntimes,
      agents: sanitizeAgents(config.agents || {}),
      quick_actions: config.quick_actions || [],
      settings: config.settings || {}
    };

    res.json({ config: safeConfig });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * 更新 AI 配置
 * POST /api/ai/config
 */
router.post('/api/ai/config', async (req, res) => {
  try {
    const newConfig = req.body;

    // 只允许更新特定字段（CSC 配置存入 user_config，不再写入 ai.yaml）
    const allowedUpdate = {
      quick_actions: newConfig.quick_actions,
      settings: newConfig.settings
    };

    const success = openclaw.updateConfig(allowedUpdate);

    // 同时保存该用户AI配置（供定时任务使用，按工号唯一）
    // 这里**只管 openclaw**：CSC 执行机配置有自己的保存入口（POST /api/ai/csc/config），
    // 两个子页各存各的，在 OpenClaw 页点保存不会顺手改掉执行机地址/密码。
    if (success && newConfig.openclaw?.base_url) {
      try {
        const currentUser = getCurrentUser(req);
        const employeeId = currentUser?.name;       // 工号（name字段）
        const employeeName = currentUser?.user_name; // 姓名

        if (!employeeId) {
          log.warn('[AI配置] 无法获取当前用户工号，跳过保存到user_config');
        } else {
          const serverConfig = {};
          if (newConfig.openclaw?.base_url && newConfig.openclaw?.hook_token) {
            serverConfig.base_url = newConfig.openclaw.base_url;
            serverConfig.hook_token = newConfig.openclaw.hook_token;
            serverConfig.default_agent = newConfig.openclaw.default_agent;
          }
          // 读取已有配置，合并后保存
          const [existingRows] = await dbPool.query(`SELECT config_value FROM user_config WHERE employee_id = ?`, [employeeId]);
          let mergedConfig = serverConfig;
          if (existingRows.length > 0) {
            try {
              const existing = JSON.parse(existingRows[0].config_value);
              mergedConfig = { ...existing, ...serverConfig };
            } catch (_) {}
          }
          await dbPool.query(
            `INSERT INTO user_config (config_key, employee_id, employee_name, config_value)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE employee_name = ?, config_value = ?, update_time = NOW()`,
            [employeeId, employeeId, employeeName || '', JSON.stringify(mergedConfig), employeeName || '', JSON.stringify(mergedConfig)]
          );
          log.info(`[AI配置] 保存用户配置: employee_id=${employeeId}, employee_name=${employeeName}`);
        }
      } catch (e) {
        log.warn(`[AI配置] 保存用户配置失败: ${e.message}`);
      }
    }

    if (success) {
      res.json({ success: true, message: '配置已更新' });
    } else {
      res.status(500).json({ error: '配置更新失败' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * POST /api/ai/csc/config — 保存「CSC 执行机基础配置」
 * body: { cloud_ip, cloud_password?, plugin_dir? }
 *
 * 与 `/api/ai/config` 分开：那个只管 openclaw，这个只管执行机。
 * 原来 CSC 的 IP/密码是搭 OpenClaw 的保存一起写库的，而 CSC 子页根本没有
 * 保存按钮 —— 结果就是"初始化过工作区，但库里没有密码"，技能状态/同步
 * 全部报 NO_CREDENTIAL。这里给它一个独立、明确落库的入口。
 *
 * 密码**可缺省**：只改 IP 或插件目录时不必重新输入密码，沿用库里已有的。
 * 响应不回显密码，只回 `password_set`。
 */
router.post('/api/ai/csc/config', async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);
    const employeeId = currentUser?.userid || currentUser?.name;
    const employeeName = currentUser?.user_name || currentUser?.name || '';
    if (!employeeId) return res.status(401).json({ success: false, error: '未获取到用户工号' });

    const b = req.body || {};
    const cloudIp = String(b.cloud_ip || '').trim();
    const password = b.cloud_password == null ? null : String(b.cloud_password);
    const pluginDir = b.plugin_dir == null ? null : String(b.plugin_dir).trim();

    if (!cloudIp) return res.status(400).json({ success: false, error: '缺少执行机 IP' });
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(cloudIp)) {
      return res.status(400).json({ success: false, error: '执行机 IP 格式不正确' });
    }

    const [rows] = await dbPool.query(
      'SELECT config_value FROM user_config WHERE employee_id = ?', [String(employeeId)]);
    let existing = {};
    if (rows.length) {
      try { existing = JSON.parse(rows[0].config_value) || {}; } catch (_) {}
    }

    const merged = { ...existing };
    merged.csc_cloud_ip = cloudIp;
    if (password) merged.csc_cloud_password = password;
    if (pluginDir !== null) merged.csc_plugin_dir = pluginDir;

    if (!merged.csc_cloud_password) {
      return res.status(400).json({ success: false, error: '还没有保存过执行机密码，请填写密码' });
    }

    await dbPool.query(
      `INSERT INTO user_config (config_key, employee_id, employee_name, config_value)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE employee_name = ?, config_value = ?, update_time = NOW()`,
      [employeeId, employeeId, employeeName, JSON.stringify(merged),
       employeeName, JSON.stringify(merged)]
    );
    log.info(`[CSC配置] 已保存 employee=${employeeId} ip=${cloudIp} ` +
      `pw=${password ? 'updated' : 'kept'}`);

    // 保存即重新绑定预置工作区：地址/密码变了，旧绑定可能已经指向错的机器。
    // 失败不回滚配置——配置本身是对的，绑定失败由页面上的工作区卡片单独报。
    let bind = null;
    try {
      const builtin = await workspaceAgent.getBuiltinTemplate();
      if (builtin) {
        const r = await workspaceAgent.initRuntime(builtin.id, {
          employeeId, employeeName, cloudIp, cloudPassword: merged.csc_cloud_password,
        });
        bind = { ok: !!r.ok, workspace_agent_id: builtin.id };
        log.info(`[CSC配置] 预置工作区绑定: employee=${employeeId} ok=${r.ok}` +
          (r.ok ? '' : ` err=${(r.result && r.result.error) || ''}`));
      }
    } catch (be) {
      bind = { ok: false, error: be.message };
      log.warn(`[CSC配置] 预置工作区绑定异常: ${be.message}`);
    }

    res.json({
      success: true,
      cloud_ip: cloudIp,
      plugin_dir: merged.csc_plugin_dir || '',
      password_set: true,
      binding: bind,
    });
  } catch (e) {
    log.warn(`[CSC配置] 保存失败: ${e.message}`);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * 手动初始化/刷新 shenma 运行时绑定（csc 配置后调用）
 * POST /api/ai/csc/init
 * body: { cloud_ip, cloud_password, plugin_dir }
 */
router.post('/api/ai/csc/init', async (req, res) => {
  try {
    const currentUser = getCurrentUser(req);
    const employeeId = currentUser?.userid || currentUser?.name;
    const employeeName = currentUser?.user_name || '';
    if (!employeeId) return res.status(401).json({ error: '未获取到用户工号' });

    const { cloud_ip, cloud_password } = req.body || {};
    if (!cloud_ip || !cloud_password) {
      return res.status(400).json({ error: '缺少 cloud_ip 或 cloud_password' });
    }

    // 绑定落在**预置工作区**上：这是该用户第一次建立运行时，之后
    // 其他工作区各自在自己的卡片上初始化。不再有"默认运行时"这个槽位。
    const builtin = await workspaceAgent.getBuiltinTemplate();
    if (!builtin) return res.status(503).json({ error: '预置工作区尚未创建' });
    const initRes = await workspaceAgent.initRuntime(builtin.id, {
      employeeId, employeeName, cloudIp: cloud_ip, cloudPassword: cloud_password
    });
    const bindResult = initRes.result || {};

    log.info(`[AI运行时] 手动绑定 employee=${employeeId} status=${bindResult.status}` +
      (bindResult.status === 'ok' ? ` device=${bindResult.deviceId} ws=${bindResult.workspaceId}` : ` err=${bindResult.error}`));

    // 脱敏返回（不含 token / lk_key）
    res.json({
      success: bindResult.status === 'ok',
      status: bindResult.status,
      error: bindResult.error,
      device_id: bindResult.deviceId,
      daemon_id: bindResult.daemonId,
      device_display_name: bindResult.deviceDisplayName,
      workspace_id: bindResult.workspaceId,
      workspace_name: bindResult.workspaceName,
      workspace_path: bindResult.workspacePath,
      workspace_dir_error: bindResult.workspaceDirError || null,
      token_expiry_at: bindResult.tokenExpiryAt
    });
  } catch (error) {
    log.warn(`[AI运行时] 初始化失败: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 清除会话上下文（可选功能）
 * POST /api/ai/clear-session
 */
router.post('/api/ai/clear-session', (req, res) => {
  try {
    const user = getClientUser(req);

    // OpenClaw 目前没有提供清除会话的 API
    // 这里可以通过发送特殊消息或修改 session key 来实现
    // 暂时返回成功，由前端重新开始对话

    log.info(`[AI聊天] 用户 ${user} 清除会话`);

    res.json({
      success: true,
      message: '会话已清除，下次对话将重新开始',
      user
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = {
  init,
  registerWebSocket,
  router
};