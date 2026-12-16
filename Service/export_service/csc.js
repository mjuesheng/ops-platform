/**
 * CSC SSH 执行模块
 * 通过 sshpass + SSH 在云端 VSCode 环境后台执行 csc 命令
 * 使用 nohup 将命令挂在远端后台，通过 tail -f 日志实现流式读取
 * 使用 csc --output-format stream-json 获取结构化输出
 */
const { spawn } = require('child_process');
const logger = require('../utils/logger');
const log = logger.createLogger('csc');

// CSC 命令超时（30分钟）
const CSC_EXEC_TIMEOUT = 1800000;

// 云端 VSCode 环境所需的环境变量：
// - source /etc/profile 加载用户配置
// - csc 认证文件位于 ~/.costrict/share/auth.json，但不同环境 HOME 不同
//   （189: auth.json 在 /config, HOME=/root; 203: auth.json 在 /root, HOME=/root）
// - 方案：检测 auth.json 位置，动态设置 HOME 使 csc 能找到认证文件
// - PATH 兜底：只有 csc 不在 PATH 中时才追加常见路径
const CSC_FALLBACK_PATH = '/config/workspace/.venv/bin:/config/.local/nodejs/bin:/config/.costrict/bin';

// 远端日志存放路径模板
const CSC_LOG_TEMPLATE = '/tmp/csc_ops_{ts}.log';
// 远端 prompt 临时文件模板
const CSC_PROMPT_TEMPLATE = '/tmp/csc_prompt_{ts}';

// 环境变量前缀命令：source /etc/profile，兜底确保 csc 可执行
const CSC_ENV_PREFIX = `source /etc/profile && { command -v csc >/dev/null 2>&1 || export PATH="${CSC_FALLBACK_PATH}:\$PATH"; }`;

/**
 * 检测远端 csc 认证文件位置，动态设置 HOME
 * csc 从 $HOME/.costrict/share/auth.json 读取认证信息
 * 有些环境 auth.json 在 /config 下（HOME 需设为 /config），有些在 /root 下（保持默认）
 * @returns {string} 需要额外 export 的 HOME 设置，或空字符串
 */
async function detectCscHome(host, password) {
  const result = await sshExec(
    host, password,
    `test -f /config/.costrict/share/auth.json && test -f /config/.costrict/settings.json && echo CONFIG || echo ROOT`,
    5000
  );
  if (result.stdout.trim() === 'CONFIG' && result.code === 0) {
    return ' && export HOME=/config';
  }
  return '';
}

// SSH 公共参数
const SSH_COMMON_ARGS = [
  '-o', 'StrictHostKeyChecking=no',
  '-o', 'UserKnownHostsFile=/dev/null',
  '-o', 'ConnectTimeout=10',
  '-o', 'ServerAliveInterval=30',
  '-o', 'ServerAliveCountMax=3',
  '-p', '22'
];

/**
 * 通过 sshpass + SSH 执行一次性命令并获取输出
 * @param {string} host
 * @param {string} password
 * @param {string} command
 * @param {number} timeout - 毫秒
 * @returns {Promise<{stdout: string, stderr: string, code: number}>}
 */
function sshExec(host, password, command, timeout = 30000) {
  return new Promise((resolve, reject) => {
    const args = ['-p', password, 'ssh', ...SSH_COMMON_ARGS, `root@${host}`, command];
    const proc = spawn('sshpass', args, { shell: false });
    let stdout = '';
    let stderr = '';
    let timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`SSH 命令超时（${timeout}ms）`));
    }, timeout);

    proc.stdout.on('data', d => stdout += d.toString());
    proc.stderr.on('data', d => stderr += d.toString());
    proc.on('close', code => {
      clearTimeout(timer);
      resolve({ stdout: stdout.trim(), stderr: stderr.trim(), code: code ?? -1 });
    });
    proc.on('error', err => {
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(new Error('sshpass未安装，请执行: apt-get install sshpass'));
      } else {
        reject(err);
      }
    });
  });
}

/**
 * 通过 SSH 启动远端 csc 命令（nohup 后台执行）
 * @returns {Promise<{pid: string, logFile: string, promptFile: string}>}
 */
async function launchCscRemote(host, password, pluginPath, prompt, isStream, sessionId) {
  const ts = Date.now();
  const logFile = CSC_LOG_TEMPLATE.replace('{ts}', ts);
  const promptFile = CSC_PROMPT_TEMPLATE.replace('{ts}', ts);

  // 检测远端 auth.json 位置，动态设置 HOME
  const homeExport = await detectCscHome(host, password);

  // 用 base64 编码 prompt 写入临时文件，避免 shell 转义问题
  const b64Prompt = Buffer.from(prompt).toString('base64');

  // 构建 csc 命令参数
  const cscFlags = [
    '--plugin-dir', pluginPath,
    '--dangerously-skip-permissions'
  ];
  if (isStream) {
    cscFlags.push('--output-format', 'stream-json', '--verbose', '--include-partial-messages');
  }
  if (sessionId) {
    cscFlags.push('--resume', sessionId);
  }

  // 完整命令：写 prompt 临时文件 → 设置环境变量 → 执行 csc → 清理临时文件
  const innerCmd = [
    `echo "${b64Prompt}" | base64 -d > ${promptFile}`,
    CSC_ENV_PREFIX + homeExport,
    `export IS_SANDBOX=1`,
    `csc ${cscFlags.join(' ')} -p "$(cat ${promptFile})"`,
    `rm -f ${promptFile}`
  ].join(' && ');

  // nohup 后台执行，输出重定向到日志文件，& 后台运行，然后 echo $! 获取 PID
  const nohupCmd = `nohup bash -c '${innerCmd.replace(/'/g, "'\\''")}' > ${logFile} 2>&1 & echo $!`;

  log.info(`[CSC] 启动远端命令 (prompt 长度: ${prompt.length}, stream: ${isStream}, session: ${sessionId || 'new'})`);

  const result = await sshExec(host, password, nohupCmd, 15000);
  if (result.code !== 0) {
    throw new Error(`远端启动 csc 失败: ${result.stderr || result.stdout}`);
  }

  const pid = result.stdout.split('\n').pop().trim();
  if (!pid || !/^\d+$/.test(pid)) {
    throw new Error(`无法获取远端 csc 进程 PID: ${result.stdout}`);
  }

  log.info(`[CSC] 远端进程已启动: PID=${pid}, log=${logFile}`);
  return { pid, logFile, promptFile };
}

/**
 * 流式读取远端日志并解析 stream-json 事件
 * 使用轮询方式：每隔 pollInterval 读取新增内容，避免 SSH 管道缓冲问题
 * @param {string} host
 * @param {string} password
 * @param {string} logFile
 * @param {string} pid - 远端 csc 进程 PID
 * @param {Function} onStream - (content: string) => void
 * @param {number} [pollInterval=1000] - 轮询间隔（毫秒）
 * @returns {Promise<{success: boolean, content: string, sessionId: string|null}>}
 */
function tailLogAndParse(host, password, logFile, pid, onStream, pollInterval = 1000) {
  return new Promise((resolve, reject) => {
    let fullContent = '';
    let sessionId = null;
    let settled = false;
    let lastOffset = 0;  // 已读取的字节数
    let killTimer = null;

    const settle = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      fn(arg);
    };

    // 30 分钟超时
    killTimer = setTimeout(() => {
      log.warn(`[CSC] 命令超时，杀远端进程 PID=${pid}`);
      sshExec(host, password, `kill -9 ${pid} 2>/dev/null; rm -f ${logFile}`, 10000).catch(() => {});
      settle(resolve, { success: false, content: fullContent, sessionId, timeout: true });
    }, CSC_EXEC_TIMEOUT);

    // 等待日志文件创建
    const waitForLog = async () => {
      for (let i = 0; i < 15; i++) {
        const check = await sshExec(host, password, `test -f ${logFile} && echo EXISTS || echo MISSING`, 5000);
        if (check.stdout.trim() === 'EXISTS') return true;
        await new Promise(r => setTimeout(r, 1000));
      }
      return false;
    };

    // 轮询读取日志新增内容
    const poll = async () => {
      if (settled) return;

      try {
        // 读取新增内容（从 lastOffset 开始的字节）+ 检查进程是否还在运行
        const cmd = `awk 'NR>${lastOffset}' ${logFile} 2>/dev/null; echo "---OFFSET=$(wc -l < ${logFile} 2>/dev/null || echo 0)---"; kill -0 ${pid} 2>/dev/null; echo "PID_RUNNING=$?"`;
        const result = await sshExec(host, password, cmd, 10000);

        // 提取新行和偏移量
        const offsetMatch = result.stdout.match(/---OFFSET=(\d+)---/);
        const pidMatch = result.stdout.match(/PID_RUNNING=(\d+)/);
        const newOffset = offsetMatch ? parseInt(offsetMatch[1]) : lastOffset;
        const pidRunning = pidMatch ? pidMatch[1] === '0' : true;

        // 提取日志内容（在 OFFSET 标记之前的行）
        const logContent = result.stdout.split(/---OFFSET=\d+---/)[0] || '';

        if (logContent.trim()) {
          for (const line of logContent.split('\n')) {
            if (!line.trim()) continue;
            try {
              const event = JSON.parse(line);
              const parsed = parseStreamEvent(event);
              if (parsed) {
                if (parsed.content) {
                  fullContent += parsed.content;
                  onStream?.(parsed.content);
                }
                if (parsed.sessionId) {
                  sessionId = parsed.sessionId;
                }
                if (parsed.done) {
                  log.info(`[CSC] 命令完成, session_id=${sessionId || 'N/A'}`);
                  sshExec(host, password, `rm -f ${logFile}`, 5000).catch(() => {});
                  settle(resolve, { success: true, content: fullContent, sessionId });
                  return;
                }
              }
            } catch (_) {
              const text = stripNoise(line);
              if (text) {
                fullContent += text + '\n';
                onStream?.(text + '\n');
              }
            }
          }
        }

        lastOffset = newOffset;

        // 如果进程已退出且没有更多数据，读取完整日志作为兜底
        if (!pidRunning && !settled) {
          const catResult = await sshExec(host, password, `cat ${logFile} 2>/dev/null; rm -f ${logFile}`, 10000);
          const finalContent = extractFinalContent(catResult.stdout, fullContent);
          const finalSessionId = extractSessionId(catResult.stdout) || sessionId;
          log.info(`[CSC] 进程退出后读取完整日志, session_id=${finalSessionId || 'N/A'}`);
          settle(resolve, { success: true, content: finalContent, sessionId: finalSessionId });
          return;
        }

        // 继续轮询
        if (!settled) {
          setTimeout(poll, pollInterval);
        }
      } catch (err) {
        log.error(`[CSC] 轮询错误: ${err.message}`);
        if (!settled) {
          setTimeout(poll, pollInterval * 2);  // 出错时加倍等待
        }
      }
    };

    waitForLog().then(logExists => {
      if (!logExists) {
        log.error(`[CSC] 日志文件 ${logFile} 未创建，可能 nohup 启动失败`);
        settle(resolve, { success: false, content: '', sessionId, error: '日志文件未创建' });
        return;
      }
      // 日志文件已创建，开始轮询
      poll();
    }).catch(err => {
      // SSH 抖动/超时会让 waitForLog reject；不接住就是未处理的 Promise 拒绝，
      // 而且外层只能干等到 30 分钟 killTimer 才结算
      log.error(`[CSC] 等待日志文件失败: ${err && err.message}`);
      settle(resolve, { success: false, content: '', sessionId, error: (err && err.message) || 'WAIT_LOG_FAILED' });
    });
  });
}

/**
 * 非流式模式：等待远端 csc 执行完成，读取完整日志
 * @param {string} host
 * @param {string} password
 * @param {string} logFile
 * @param {string} pid
 * @param {number} [timeoutMs] - 超时时间（毫秒），缺省用 CSC_EXEC_TIMEOUT
 * @returns {Promise<{success: boolean, content: string, sessionId: string|null}>}
 */
async function waitForCompletion(host, password, logFile, pid, timeoutMs) {
  const startTime = Date.now();
  const timeout = timeoutMs || CSC_EXEC_TIMEOUT;

  // 轮询检查进程是否完成
  while (Date.now() - startTime < timeout) {
    const checkResult = await sshExec(host, password, `kill -0 ${pid} 2>/dev/null; echo $?`, 10000);
    const processRunning = checkResult.stdout.trim() === '0';

    if (!processRunning) {
      // 进程已退出，读取完整日志
      const catResult = await sshExec(host, password, `cat ${logFile} 2>/dev/null; rm -f ${logFile}`, 30000);
      const content = extractFinalContent(catResult.stdout, '');
      const sessionId = extractSessionId(catResult.stdout);
      log.info(`[CSC] 非流式命令完成, session_id=${sessionId || 'N/A'}`);
      return { success: true, content, sessionId };
    }

    // 每 10 秒检查一次
    await new Promise(r => setTimeout(r, 10000));
  }

  // 超时，杀进程
  log.warn(`[CSC] 非流式命令超时，杀 PID=${pid}`);
  await sshExec(host, password, `kill -9 ${pid} 2>/dev/null; rm -f ${logFile}`, 10000).catch(() => {});
  return { success: false, content: '', sessionId: null, timeout: true };
}

/**
 * 主函数：通过 SSH 在远端执行 csc 命令
 * @param {Object} options
 * @param {string} options.cloudIp
 * @param {string} options.cloudPassword
 * @param {string} options.pluginPath
 * @param {string} options.prompt
 * @param {Function} [options.onStream] - 流式输出回调
 * @param {string} [options.sessionId] - 续接对话的 session ID
 * @param {number} [options.timeoutMs] - 非流式超时（毫秒），缺省用 CSC_EXEC_TIMEOUT
 * @returns {Promise<{success: boolean, content: string, sessionId: string|null}>}
 */
async function chat(options) {
  const { cloudIp, cloudPassword, pluginPath, prompt, onStream, sessionId, timeoutMs } = options;

  // 1. 启动远端 csc 进程
  const { pid, logFile } = await launchCscRemote(cloudIp, cloudPassword, pluginPath, prompt, !!onStream, sessionId || null);

  // 2. 根据是否需要流式输出选择读取模式
  if (onStream) {
    return await tailLogAndParse(cloudIp, cloudPassword, logFile, pid, onStream);
  } else {
    return await waitForCompletion(cloudIp, cloudPassword, logFile, pid, timeoutMs);
  }
}

/**
 * 解析 csc stream-json 事件
 * @param {Object} event
 * @returns {{content?: string, sessionId?: string, done?: boolean}|null}
 */
function parseStreamEvent(event) {
  // result 事件 = 命令执行完毕（只取 session_id 和 done 标记，不取完整 result 避免重复）
  if (event.type === 'result') {
    return {
      sessionId: event.session_id || null,
      done: true
    };
  }

  // stream_event → content_block_delta = 文本增量（流式核心）
  if (event.type === 'stream_event' && event.event) {
    const evt = event.event;
    if (evt.type === 'content_block_delta' && evt.delta) {
      return { content: evt.delta.text || '' };
    }
    // 忽略其他 stream_event 子类型（message_start, content_block_start 等）
    return null;
  }

  // assistant 事件 = 完整助手消息（只提取 session_id，内容已通过增量发送）
  if (event.type === 'assistant' && event.message) {
    if (event.session_id) {
      return { sessionId: event.session_id };
    }
    return null;
  }

  // system 事件 → 提取 session_id
  if (event.type === 'system' && event.session_id) {
    return { sessionId: event.session_id };
  }

  return null;
}

/**
 * 从完整日志中提取最终文本内容（用于非流式和兜底）
 */
function extractFinalContent(rawLog, existingContent) {
  if (!rawLog) return existingContent;

  // 从 stream-json 日志提取增量文本和 result 完整文本
  let deltaText = '';
  let resultText = '';
  for (const line of rawLog.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      // 增量文本
      if (event.type === 'stream_event' && event.event?.type === 'content_block_delta' && event.event?.delta?.text) {
        deltaText += event.event.delta.text;
      }
      // result 事件的 result 字段是完整文本
      if (event.type === 'result' && event.result) {
        resultText = event.result;
      }
      // assistant 事件的完整消息
      if (event.type === 'assistant' && event.message?.content) {
        const content = event.message.content;
        if (Array.isArray(content)) {
          const text = content.filter(c => c.type === 'text').map(c => c.text).join('');
          if (text && !resultText) resultText = text;
        }
      }
    } catch (_) {
      const text = stripNoise(line);
      if (text) deltaText += text + '\n';
    }
  }

  // 优先使用 result 完整文本（最准确），其次增量拼接，兜底原始内容
  if (resultText) return resultText;
  if (deltaText) return deltaText;
  return existingContent;
}

/**
 * 从完整日志中提取 session_id
 */
function extractSessionId(rawLog) {
  if (!rawLog) return null;
  for (const line of rawLog.split('\n')) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event.session_id) return event.session_id;
    } catch (_) {}
  }
  return null;
}

/**
 * 去除噪音信息
 */
function stripNoise(str) {
  return str
    .replace(/Warning: no stdin data received.*\n?/g, '')
    .replace(/proceeding without it.*\n?/g, '')
    .replace(/redirect stdin explicitly.*\n?/g, '')
    .replace(/skip, or wait longer\.\n?/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1b\].*?\x07/g, '')
    .replace(/\x1b\[.*?[a-zA-Z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
    .replace(/^\s*\n/gm, '')
    .trim() || '';
}

/**
 * 测试 CSC 连接（SSH + csc 认证 + csc 执行）
 * @param {string} cloudIp
 * @param {string} cloudPassword
 * @param {string} pluginPath
 * @returns {Promise<{ok: boolean, output?: string, serverNotRunning?: boolean}>}
 */
async function testConnection(cloudIp, cloudPassword, pluginPath) {
  try {
    // 检测远端 auth.json 位置，动态设置 HOME
    const homeExport = await detectCscHome(cloudIp, cloudPassword);
    const envPrefix = CSC_ENV_PREFIX + homeExport;

    // 直接执行 csc 测试（以实际执行结果为准）
    // 不单独检查 csc auth status，因为某些环境 auth 显示未登录但 --dangerously-skip-permissions 下仍可执行
    const cscResult = await sshExec(
      cloudIp, cloudPassword,
      `${envPrefix} && export IS_SANDBOX=1 && csc --plugin-dir ${pluginPath} --dangerously-skip-permissions -p "hi"`,
      120000
    );
    log.info(`[CSC] testConnection: code=${cscResult.code}, stdout=${cscResult.stdout.substring(0, 500)}, stderr=${cscResult.stderr.substring(0, 200)}`);

    if (cscResult.code === 0 && cscResult.stdout.length > 0) {
      // 执行成功，附带 auth 状态信息（不阻塞）
      let authTip = '';
      try {
        const authResult = await sshExec(cloudIp, cloudPassword, `${envPrefix} && csc auth status 2>&1`, 10000);
        const authOutput = authResult.stdout;
        if (authOutput.includes('"authMethod": "none"')) {
          authTip = '（csc auth 未登录，但 --dangerously-skip-permissions 模式下可正常执行）';
        }
      } catch (_) {}
      return { ok: true, output: cscResult.stdout.substring(0, 200) + authTip };
    }

    // 识别常见错误，给出友好提示
    const output = cscResult.stdout + cscResult.stderr;
    const isModelDeprecated = /模型.*下架|已下架/.test(output);
    if (isModelDeprecated) {
      let authInfo = '';
      try {
        const authResult = await sshExec(cloudIp, cloudPassword, `${envPrefix} && csc auth status 2>&1`, 10000);
        if (authResult.stdout.includes('"authMethod": "none"')) {
          authInfo = '，且 csc 未登录（请在 VSCode 终端执行 csc auth login）';
        }
      } catch (_) {}
      return { ok: false, output: `csc 配置的模型已下架${authInfo}。请在云端 VSCode 执行 csc auth login 重新选择模型` };
    }
    if (output.includes('Connection error') || output.includes('API Error')) {
      // API 连接失败，附带 auth 状态信息帮助定位
      let authInfo = '';
      try {
        const authResult = await sshExec(cloudIp, cloudPassword, `${envPrefix} && csc auth status 2>&1`, 10000);
        if (authResult.stdout.includes('"authMethod": "none"')) {
          authInfo = '，且 csc 未登录（请在 VSCode 终端执行 csc auth login）';
        }
      } catch (_) {}
      return { ok: false, output: `csc 无法连接 API 服务器${authInfo}。请检查云端 VSCode 网络是否可访问外网` };
    }
    if (output.includes('not found') || output.includes('command not found')) {
      return { ok: false, output: 'csc 命令未找到，请确认云端 VSCode 已安装 csc' };
    }
    return { ok: false, output: output.substring(0, 500) || `csc 退出码 ${cscResult.code}，无输出` };
  } catch (err) {
    const msg = err.message;
    if (msg.includes('ENOENT')) {
      return { ok: false, output: 'sshpass 未安装' };
    }
    if (msg.includes('ECONNREFUSED') || msg.includes('ENOTFOUND') || msg.includes('ETIMEDOUT')) {
      return { ok: false, output: `SSH 连接失败: ${msg}` };
    }
    return { ok: false, output: msg };
  }
}

module.exports = { chat, testConnection };
