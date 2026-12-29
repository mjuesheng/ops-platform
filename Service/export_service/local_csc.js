/**
 * 本机 csc 执行模块（平台内置助手）
 * 直接 spawn 本机 /usr/local/nodejs/bin/csc，设独立 HOME/CLAUDE_CONFIG_DIR
 * 加载项目级 .claude/skills + 独立 CLAUDE.md
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const logger = require('../utils/logger');
const log = logger.createLogger('local_csc');

const { loadLocalCscConfig } = require('../../config');

/** csc 在自定义配置目录下从 $CLAUDE_CONFIG_DIR/skills 加载技能。 */
function skillsDirOf(cfg) {
  const c = cfg || loadLocalCscConfig();
  const configDir = c.csc_config_dir || `${c.assistant_home}/.claude`;
  return path.join(configDir, 'skills');
}

/**
 * 把某个 agent 声明的技能同步到本机 csc 的技能目录。
 *
 * 平台内置助手在本机跑，所以「运行时拉取」这一环由平台自己完成：
 * 这里只做**本地已有目录的软链**——技能内容仍由 skillhub 装到共享目录，
 * 平台不负责下载、不负责版本。缺哪个就返回哪个，交由调用方提示。
 *
 * 已存在同名条目时先删再连，保证声明变化后目录与配置一致；
 * 不删除「配置里没声明」的条目——共享目录可能承载其它用途。
 *
 * @param {string[]} slugs
 * @returns {{dir:string, linked:string[], missing:string[], errors:Array<{slug:string,error:string}>}}
 */
function syncAgentSkills(slugs) {
  const dir = skillsDirOf();
  const result = { dir, linked: [], missing: [], errors: [] };
  if (!slugs || !slugs.length) return result;
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    result.errors.push({ slug: '*', error: `创建技能目录失败: ${e.message}` });
    return result;
  }
  const sourceRoot = (loadLocalCscConfig().skill_source_dir || '').replace(/^~/, os.homedir());
  for (const slug of slugs) {
    const target = path.join(dir, slug);
    const source = path.join(sourceRoot, slug);
    if (!sourceRoot || !fs.existsSync(source)) {
      result.missing.push(slug);
      continue;
    }
    try {
      // 已有的软链/目录都清掉，避免旧内容残留
      try { fs.rmSync(target, { recursive: true, force: true }); } catch (_) { /* ignore */ }
      // Windows 下普通目录符号链接需要管理员权限，用 junction 兼容
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(path.resolve(source), path.resolve(target), linkType);
      result.linked.push(slug);
    } catch (e) {
      result.errors.push({ slug, error: e.message });
    }
  }
  return result;
}

/**
 * 在用户消息前拼接工号元信息头
 */
function buildPrompt(userMessage, user) {
  return [
    `[当前操作用户工号: ${user || 'unknown'}]`,
    `[可用平台 API 基址: ${loadLocalCscConfig().api_base}]`,
    ``,
    `[强制指令] 调用平台 API 时必须带工号：curl -sS "$OPS_API_BASE/<路径>" -H "X-Forwarded-User: $OPS_USER"`,
    `[强制指令] 写操作（INSERT/UPDATE/DELETE、改文件、systemctl 等）必须先告知用户意图、确认后再执行，并明确说明是代用户 ${user || 'unknown'} 执行。`,
    `[强制指令] 调用数据库查数据：mysql -h localhost -u ops_assistant_ro -p'AssistantRO@2026' dfx_ops_console -e "SELECT ..."（只读账号）`,
    ``,
    userMessage
  ].join('\n');
}

/**
 * 构建 csc 命令行参数
 */
function buildArgs({ sessionId, settingsPath }) {
  const args = [
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--settings', settingsPath
  ];
  if (sessionId) {
    args.push('--resume', sessionId);
  }
  return args;
}

/**
 * 构建子进程环境变量
 */
function buildEnv({ user, assistantHome, apiBase, dbRoDsn }) {
  // 自定义配置目录时，csc 从 $CLAUDE_CONFIG_DIR/skills 加载技能（globalSkillsDir）。
  // 目录内容由 setupAgentSkills 准备好，这里只负责指向它。
  return {
    ...process.env,
    HOME: assistantHome,
    CLAUDE_CONFIG_DIR: `${assistantHome}/.claude`,
    OPS_USER: user || 'unknown',
    OPS_API_BASE: apiBase,
    OPS_DB_RO_DSN: dbRoDsn || ''
  };
}

/**
 * 解析单个 stream-json 事件
 * 返回 { content?, sessionId?, done? } 或 null
 */
function parseStreamEvent(event) {
  if (!event || typeof event !== 'object') return null;

  if (event.type === 'assistant' && event.message?.content) {
    for (const part of event.message.content) {
      if (part.type === 'text' && part.text) {
        return { content: part.text };
      }
    }
    return null;
  }

  if (event.type === 'result') {
    // csc 可能发多个 result 事件（如 subtype: "session_state_changed" 表示会话状态变化但未结束）
    // 只有 subtype 为 success/error/canceled 等"真正结束"时才标记 done
    const finalSubtypes = ['success', 'error', 'canceled_max_turns', 'cancelled'];
    if (event.subtype && finalSubtypes.includes(event.subtype)) {
      return {
        sessionId: event.session_id || null,
        done: true
      };
    }
    // 中间 result 事件只透传 session_id，不标记 done
    if (event.session_id) {
      return { sessionId: event.session_id };
    }
    return null;
  }

  return null;
}

/**
 * 主入口：调用本机 csc 执行问答
 */
async function chat({
  prompt,
  sessionId = null,
  user = 'unknown',
  onStream = null,
  timeoutMs = null
}) {
  const cfg = loadLocalCscConfig();
  const timeout = timeoutMs || cfg.timeout_ms;

  const fullPrompt = buildPrompt(prompt, user);
  const args = buildArgs({
    sessionId,
    settingsPath: `${cfg.assistant_home}/.claude/settings.json`
  });
  const env = buildEnv({
    user,
    assistantHome: cfg.assistant_home,
    apiBase: cfg.api_base,
    dbRoDsn: cfg.db_ro_dsn
  });

  return new Promise((resolve, reject) => {
    let fullContent = '';
    let resolvedSessionId = sessionId || null;
    let settled = false;
    let stdoutBuf = '';
    let killTimer = null;

    const settle = (fn, arg) => {
      if (settled) return;
      settled = true;
      if (killTimer) clearTimeout(killTimer);
      fn(arg);
    };

    const finish = (success, content, sessionId, error) => {
      settle(resolve, { success, content, sessionId, error });
    };

    const proc = spawn(cfg.csc_path, args, {
      cwd: cfg.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    proc.stdin.write(fullPrompt);
    proc.stdin.end();

    proc.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const evt = JSON.parse(line);
          const parsed = parseStreamEvent(evt);
          if (!parsed) continue;
          if (parsed.content) {
            fullContent += parsed.content;
            onStream?.(parsed.content);
          }
          if (parsed.sessionId) {
            resolvedSessionId = parsed.sessionId;
          }
          if (parsed.done) {
            proc.kill();
            finish(true, fullContent, resolvedSessionId);
            return;
          }
        } catch (_) {
          // 非 JSON 行忽略
        }
      }
    });

    proc.stderr.on('data', (chunk) => {
      log.warn(`[local_csc] stderr: ${chunk.toString().trim()}`);
    });

    proc.on('error', (err) => {
      log.error(`[local_csc] spawn 失败: ${err.message}`);
      finish(false, fullContent, resolvedSessionId, err.message);
    });

    proc.on('close', (code) => {
      if (!settled) {
        if (code === 0) {
          finish(true, fullContent, resolvedSessionId);
        } else {
          finish(false, fullContent, resolvedSessionId, `csc 退出码 ${code}`);
        }
      }
    });

    killTimer = setTimeout(() => {
      log.warn(`[local_csc] 超时，杀进程`);
      proc.kill('SIGKILL');
      finish(false, fullContent, resolvedSessionId, 'timeout');
    }, timeout);
  });
}

module.exports = {
  chat,
  syncAgentSkills,
  skillsDirOf,
  buildPrompt,
  buildArgs,
  buildEnv,
  parseStreamEvent
};
