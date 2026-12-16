/**
 * mysql 进程监控
 *
 * 场景：C86 / ARM 上使用 goldenDB 的环境，检查该环境是否存在 mysql 进程。
 * 需要在每个节点部署一个常驻探针（scripts/mysql_monitor/proc_watch.py），
 * 探针每秒读一次本机 /proc，把 mysql 进程出现的时刻写进 jsonl 日志；
 * 平台每天 05:00 读取各节点日志，判断环境上是否出现过 mysql 进程。
 *
 * 两个入口：
 *   POST /api/mysql-monitor/deploy   一键部署到选中环境的每个节点并启动探针
 *   POST /api/mysql-monitor/check    立即检查（定时任务走同一个内部函数）
 */

const productScope = require('./inspection_product_scope');
const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();

const config = require('../../config');
const logger = require('../utils/logger');
const hardwareDb = require('../export_service/hardware_db');
const { execCommandOnHost, shellQuote } = require('../api_server/modules/ssh');

const log = logger.createLogger('mysql_monitor');

const RUN_TYPE_SCHEDULED = 0;
const RUN_TYPE_MANUAL = 1;

let pool = null;

/**
 * 初始化（由 server 启动时调用）
 */
function init(dbPool) {
  pool = dbPool;
  return router;
}

function getCfg() {
  return config.loadMysqlMonitorConfig();
}

/**
 * 脚本在本机的位置（随代码库发布）
 */
function localScriptPath(cfg) {
  return path.isAbsolute(cfg.script_path)
    ? cfg.script_path
    : path.join(__dirname, '..', '..', cfg.script_path);
}

/**
 * 读取要分发的脚本内容，只读一次
 */
let scriptCache = null;
function readScript(cfg) {
  if (scriptCache) return scriptCache;
  const p = localScriptPath(cfg);
  scriptCache = fs.readFileSync(p, 'utf8');
  return scriptCache;
}

/**
 * 硬件库没有该环境时（ACG 无硬件记录），以 env_info 的登记值为准。
 * 只取数据源与字段，口径不变：节点、账号、端口、口令。
 */
async function envRow(envIp) {
  if (!pool) return null;
  try {
    const [rows] = await pool.query(
      `SELECT cluster_ip, platform_product_code, ssh_user, ssh_port, collect_password,
              node_ips, monitor_nodes
         FROM env_info WHERE cluster_ip = ? LIMIT 1`, [envIp]);
    return rows[0] || null;
  } catch (e) {
    log.warn(`[mysql监控] 读取环境 ${envIp} 登记信息失败: ${e.message}`);
    return null;
  }
}

function jsonNodes(value) {
  let parsed = value;
  if (typeof parsed === 'string') {
    const text = parsed.trim();
    if (text.startsWith('[') || text.startsWith('{')) {
      try { parsed = JSON.parse(text); } catch { parsed = text; }
    }
  }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') return Object.keys(parsed.nodes || parsed);
  return String(parsed || '').split(',');
}

/**
 * 环境认证信息。密码按平台通用规则补 sangfornetwork 后缀。
 */
async function getEnvAuth(envIp) {
  const authInfo = await hardwareDb.getClusterAuthInfo(envIp).catch(() => null);
  if (authInfo?.password) {
    const password = authInfo.password.includes('sangfornetwork')
      ? authInfo.password
      : `${authInfo.password}sangfornetwork`;

    return {
      sshUser: authInfo.ssh_user || 'root',
      sshPort: authInfo.ssh_port || 22,
      sshPassword: password,
      productType: authInfo.productType || 'hci'
    };
  }
  // ACG 环境没有硬件库记录：口令是 env_info 里登记的采集口令，原样使用。
  const env = await envRow(envIp);
  if (!env?.collect_password) return null;
  return {
    sshUser: env.ssh_user || 'root',
    sshPort: env.ssh_port || 22,
    sshPassword: env.collect_password,
    productType: env.platform_product_code || 'acg'
  };
}

/**
 * 环境下的节点 IP 列表（SCP 为虚拟节点）
 */
async function getEnvNodeIps(envIp) {
  const joined = await hardwareDb.getClusterNodeIps(envIp).catch(() => '');
  const listed = String(joined || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (listed.length) return listed;
  const env = await envRow(envIp);
  if (!env) return [];
  const registered = jsonNodes(env.monitor_nodes).map(s => String(s).trim()).filter(Boolean);
  const nodes = registered.length ? registered : jsonNodes(env.node_ips);
  return nodes.map(s => String(s).trim()).filter(Boolean);
}

/**
 * 在节点上执行命令；SCP 经 ssh_host 转发到宿主机（监控的是宿主机 /proc）。
 */
async function execOnNode(nodeIp, auth, command, cfg) {
  return execCommandOnHost(
    nodeIp,
    auth.sshUser,
    auth.sshPassword,
    command,
    auth.sshPort,
    cfg.ssh_timeout_ms,
    auth.productType
  );
}

function toBase64FileArgs(content, remotePath) {
  // 内联 base64 下发：不依赖本机到节点的 scp 通道，
  // 且脚本大小（约 10KB）远低于命令行参数上限。
  return `printf '%s' '${Buffer.from(content, 'utf8').toString('base64')}' | base64 -d > ${shellQuote(remotePath)}`;
}

/**
 * systemd unit 内容。探针前台跑 `run`，由 systemd 负责守护与开机自启。
 *
 * 用 Type=simple 直接跑 run，而不是跑 `start`：start 会再 fork 一个脱离会话的
 * 子进程后立刻退出，systemd 会以为服务已结束，反而失去守护意义。
 */
function makeServiceFile(cfg) {
  const remoteDir = cfg.remote_dir;
  // 用绝对路径：systemd 的 PATH 只有 /usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin，
  // 若 python3 装在 /usr/local/... 之外的自定义位置会找不到
  const args = [
    `/usr/bin/env ${cfg.python_bin} ${remoteDir}/proc_watch.py run`,
    `--log-dir ${cfg.status_log_dir}`,
    `--interval ${Number(cfg.scan_interval_seconds) || 1}`
  ];

  return `[Unit]
Description=mysql process watch probe (dfx-ops-console)
After=network.target

[Service]
Type=simple
WorkingDirectory=${remoteDir}
ExecStart=${args.join(' ')}
Restart=on-failure
RestartSec=${Number(cfg.systemd?.restart_sec) || 10}
StartLimitInterval=0

[Install]
WantedBy=multi-user.target
`;
}

/**
 * 节点是否支持 systemd（PID 1 是 systemd 且 systemctl 可用）
 */
async function hasSystemd(nodeIp, auth, cfg) {
  const r = await execOnNode(
    nodeIp,
    auth,
    `command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ] && echo SYSTEMD_OK || echo NO_SYSTEMD`,
    cfg
  );
  return /SYSTEMD_OK/.test(r.output || '');
}

/**
 * 用 systemd 部署：写 unit → daemon-reload → enable → restart
 */
async function deployWithSystemd(nodeIp, auth, cfg, steps) {
  const service = cfg.systemd.service_name;

  if (!(await hasSystemd(nodeIp, auth, cfg))) {
    steps.push({ step: 'systemd_check', code: 1, error: '节点不支持 systemd' });
    return { ok: false, error: '节点不支持 systemd（无可用的 systemctl），无法托管探针；可在配置中关闭 systemd.enabled 改用裸进程方式' };
  }

  const unitPath = `/etc/systemd/system/${service}.service`;
  const write = await execOnNode(nodeIp, auth, toBase64FileArgs(makeServiceFile(cfg), unitPath), cfg);
  steps.push({ step: 'write_unit', code: write.code, error: write.error });
  if (write.code !== 0) {
    return { ok: false, error: `写入 systemd unit 失败: ${write.error || write.output}` };
  }

  // reset-failed：上次部署失败留下的 failed 状态会让 restart 直接拒绝
  const reload = await execOnNode(
    nodeIp,
    auth,
    `systemctl reset-failed ${shellQuote(service)} 2>/dev/null; systemctl daemon-reload` +
    ` && systemctl enable ${shellQuote(service)}` +
    ` && systemctl restart ${shellQuote(service)}`,
    cfg
  );
  steps.push({ step: 'systemctl', code: reload.code, output: reload.output, error: reload.error });
  if (reload.code !== 0) {
    return { ok: false, error: `systemctl 启动失败: ${reload.error || reload.output}` };
  }

  // systemctl restart 返回后进程可能还没起来，重试几次再看状态
  let running = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const st = await execOnNode(nodeIp, auth, `systemctl is-active ${shellQuote(service)}`, cfg);
    if (/^active/m.test((st.output || '').trim())) { running = true; break; }
    await sleep(1000);
  }
  steps.push({ step: 'verify', code: running ? 0 : 1, output: running ? 'active' : 'not active' });

  return running ? { ok: true } : { ok: false, error: 'systemd 服务未进入 active 状态' };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 部署到单个节点
 */
async function deployToNode(envIp, nodeIp, auth, cfg, scriptContent) {
  const remoteDir = cfg.remote_dir;
  const remoteScript = `${remoteDir}/proc_watch.py`;

  const steps = [];

  const prepCmd = `mkdir -p ${shellQuote(remoteDir)} ${shellQuote(cfg.status_log_dir)}`;
  const prep = await execOnNode(nodeIp, auth, prepCmd, cfg);
  steps.push({ step: 'mkdir', code: prep.code, error: prep.error });
  if (prep.code !== 0) {
    return { node_ip: nodeIp, status: 'failed', steps, error: `创建目录失败: ${prep.error || prep.output}` };
  }

  const write = await execOnNode(nodeIp, auth, toBase64FileArgs(scriptContent, remoteScript), cfg);
  steps.push({ step: 'write_script', code: write.code, error: write.error });
  if (write.code !== 0) {
    return { node_ip: nodeIp, status: 'failed', steps, error: `写入脚本失败: ${write.error || write.output}` };
  }

  const chmod = await execOnNode(nodeIp, auth, `chmod 755 ${shellQuote(remoteScript)}`, cfg);
  steps.push({ step: 'chmod', code: chmod.code, error: chmod.error });

  const useSystemd = cfg.systemd?.enabled !== false;

  // 先停旧实例，保证用新脚本内容重启：
  // - systemd 方式：stop 掉自己托管的服务，同时清掉历史上以裸进程方式起过的实例，避免两个探针同时写日志
  // - 裸进程方式：脚本已在跑时 start 会直接返回 1，必须先 stop
  const stopCmd = useSystemd
    ? `systemctl reset-failed ${shellQuote(cfg.systemd.service_name)} 2>/dev/null;` +
      ` systemctl stop ${shellQuote(cfg.systemd.service_name)} 2>/dev/null || true;` +
      ` cd ${shellQuote(remoteDir)} && ${cfg.python_bin} proc_watch.py stop --log-dir ${shellQuote(cfg.status_log_dir)} || true`
    : `cd ${shellQuote(remoteDir)} && ${cfg.python_bin} proc_watch.py stop --log-dir ${shellQuote(cfg.status_log_dir)}`;
  await execOnNode(nodeIp, auth, stopCmd, cfg);

  // 清空历史命中日志：旧脚本的记录（例如早期把 goldendb_engine 当命中）会留在同一个
  // jsonl 里，若不清空，检查接口按时间窗统计时会把旧口径的记录算成当前命中，导致误报。
  // 部署即代表「从此刻起按当前脚本重新统计」，故每次部署都从空日志开始。
  const hitLog = `${cfg.status_log_dir}/${cfg.hit_log_file}`;
  const textLog = `${cfg.status_log_dir}/proc_watch.log`;
  const clearCmd = `: > ${shellQuote(hitLog)}; : > ${shellQuote(textLog)}`;
  const cleared = await execOnNode(nodeIp, auth, clearCmd, cfg);
  steps.push({ step: 'clear_log', code: cleared.code, error: cleared.error });

  if (useSystemd && cfg.start_after_deploy) {
    const sys = await deployWithSystemd(nodeIp, auth, cfg, steps);
    if (!sys.ok) {
      return { node_ip: nodeIp, status: 'failed', steps, error: sys.error };
    }
  } else if (cfg.start_after_deploy) {
    const startCmd = `cd ${shellQuote(remoteDir)} && ${cfg.python_bin} proc_watch.py start` +
      ` --log-dir ${shellQuote(cfg.status_log_dir)} --interval ${Number(cfg.scan_interval_seconds) || 1}`;
    const started = await execOnNode(nodeIp, auth, startCmd, cfg);
    steps.push({ step: 'start', code: started.code, output: started.output, error: started.error });
    if (started.code !== 0) {
      return { node_ip: nodeIp, status: 'failed', steps, error: `启动探针失败: ${started.error || started.output}` };
    }
  }

  const statusRes = await readNodeStatus(nodeIp, auth, cfg);
  steps.push({ step: 'status', code: statusRes.code, output: statusRes.output, error: statusRes.error });

  return {
    node_ip: nodeIp,
    status: statusRes.running ? 'success' : 'failed',
    running: statusRes.running,
    managed: statusRes.managed,
    service: statusRes.managed ? cfg.systemd.service_name : null,
    steps,
    error: statusRes.running ? null : (statusRes.error || '探针未运行')
  };
}

/**
 * 读取节点探针状态与命中记录
 * 返回 { running, totalHits, code, output, error }
 */
async function readNodeStatus(nodeIp, auth, cfg) {
  const managed = cfg.systemd?.enabled !== false;
  // systemd 托管时进程由 systemd 拉起，没有 pid 文件，必须问 systemd 要运行状态；
  // 命中数仍由探针 status 子命令统计日志行数。
  const probeStatusCmd = `cd ${shellQuote(cfg.remote_dir)} && ${cfg.python_bin} proc_watch.py status --log-dir ${shellQuote(cfg.status_log_dir)}`;
  const cmd = managed
    ? `systemctl is-active ${shellQuote(cfg.systemd.service_name)} 2>/dev/null; ${probeStatusCmd}`
    : probeStatusCmd;
  const r = await execOnNode(nodeIp, auth, cmd, cfg);
  const output = r.output || '';
  const active = /^active/m.test(output.trim());
  // 与裸进程模式的对外语义保持一致：running 即「探针确实在跑」；
  // 但 systemd 托管时额外提供 managed/systemd 字段，便于界面区分托管方式
  const running = managed ? active : /运行中：pid=/.test(output);
  return {
    running,
    managed,
    systemd: active,
    totalHits: Number((output.match(/累计命中记录：(\d+)\s*条/) || [])[1] || 0),
    code: r.code,
    output,
    error: r.error
  };
}

/**
 * 解析 jsonl 命中日志，统计时间窗内的命中条数与样本。
 *
 * 探针每个 tick 命中都追加一行，日志全量保留；必须按时间戳过滤时间窗，
 * 否则很久以前的历史命中会被当成当天的结果。
 */
function parseHitsInWindow(jsonlText, windowStartMs) {
  let hits = 0;
  let sample = null;
  for (const line of String(jsonlText || '').split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const ms = parseLogTs(rec.ts);
    if (ms == null || ms < windowStartMs) continue;
    hits += 1;
    if (!sample) {
      const first = Array.isArray(rec.output) ? rec.output[0] : '';
      sample = String(first || '').slice(0, 500) || null;
    }
  }
  return { hits, sample };
}

/**
 * proc_watch.py 写的是本机本地时间（%Y-%m-%d %H:%M:%S，不带时区）
 */
function parseLogTs(ts) {
  if (!ts) return null;
  const m = String(ts).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  return new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    Number(m[4]), Number(m[5]), Number(m[6])
  ).getTime();
}

/**
 * 检查单个节点：先看探针是否在跑，再读日志统计窗口内命中
 */
async function checkNode(nodeIp, auth, cfg, windowStartMs) {
  const status = await readNodeStatus(nodeIp, auth, cfg);
  if (!status.running) {
    return {
      node_ip: nodeIp,
      status: 'unknown',
      hits: 0,
      sample: null,
      error_msg: status.code === 0 ? '探针未运行（未部署或已退出）' : (status.error || '无法读取探针状态')
    };
  }

  const jsonlPath = `${cfg.status_log_dir}/${cfg.hit_log_file}`;
  const r = await execOnNode(
    nodeIp,
    auth,
    `test -f ${shellQuote(jsonlPath)} && cat ${shellQuote(jsonlPath)} || true`,
    cfg
  );
  if (r.code !== 0) {
    return { node_ip: nodeIp, status: 'error', hits: 0, sample: null, error_msg: r.error || '读取命中日志失败' };
  }

  const { hits, sample } = parseHitsInWindow(r.output, windowStartMs);
  return {
    node_ip: nodeIp,
    status: hits > 0 ? 'ok' : 'absent',
    hits,
    sample,
    error_msg: null
  };
}

/**
 * 并发执行，保序返回。worker 自身抛错转成 rejected 结果，不中断整体。
 */
async function runWithConcurrency(items, worker, concurrency) {
  const results = new Array(items.length);
  let next = 0;
  const size = Math.max(1, Number(concurrency) || 1);
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = { ok: true, value: await worker(items[i], i) };
      } catch (e) {
        results[i] = { ok: false, error: e };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 环境 → 节点 的并发检查；结果落库
 */
async function checkEnv(envIp, runType, cfg, runAt, windowStartMs) {
  const auth = await getEnvAuth(envIp);
  if (!auth) {
    return {
      env_ip: envIp,
      status: 'error',
      nodes: [],
      error_msg: '未找到认证信息（密码缺失）'
    };
  }

  let nodeIps;
  try {
    nodeIps = await getEnvNodeIps(envIp);
  } catch (e) {
    return { env_ip: envIp, status: 'error', nodes: [], error_msg: `获取节点列表失败: ${e.message}` };
  }
  if (nodeIps.length === 0) {
    return { env_ip: envIp, status: 'error', nodes: [], error_msg: '环境没有可用节点' };
  }

  const settled = await runWithConcurrency(
    nodeIps,
    nodeIp => checkNode(nodeIp, auth, cfg, windowStartMs),
    cfg.node_concurrency
  );

  const nodes = settled.map((r, i) => r.ok
    ? r.value
    : { node_ip: nodeIps[i], status: 'error', hits: 0, sample: null, error_msg: r.error?.message || '检查异常' });

  const hasHit = nodes.some(n => n.status === 'ok');
  const hasUnknown = nodes.some(n => n.status === 'unknown' || n.status === 'error');
  const envStatus = hasHit ? 'ok' : (hasUnknown ? 'unknown' : 'absent');

  if (pool) {
    try {
      await Promise.all(nodes.map(n => pool.query(
        `INSERT INTO mysql_proc_check_result
           (cluster_ip, node_ip, run_at, run_type, status, hits, sample, error_msg)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [envIp, n.node_ip, runAt, runType, n.status, n.hits || 0, n.sample || null, n.error_msg || null]
      )));
    } catch (e) {
      log.error(`[mysql监控] 写入检查结果失败 ${envIp}: ${e.message}`);
    }
  }

  return { env_ip: envIp, status: envStatus, nodes, error_msg: null };
}

/**
 * 对一批环境执行检查（定时任务与手动触发的公共入口）
 */
async function runCheckForEnvs(envIps, { runType = RUN_TYPE_MANUAL } = {}) {
  const cfg = getCfg();
  const runAt = new Date();
  const windowStartMs = runAt.getTime() - (Number(cfg.check_window_hours) || 24) * 3600 * 1000;
  const runAtSql = formatSqlDatetime(runAt);

  const settled = await runWithConcurrency(
    envIps,
    envIp => checkEnv(envIp, runType, cfg, runAtSql, windowStartMs),
    Number(cfg.env_concurrency) || 3
  );

  const results = settled.map((r, i) => r.ok
    ? r.value
    : { env_ip: envIps[i], status: 'error', nodes: [], error_msg: r.error?.message || '检查异常' });

  const summary = {
    total: results.length,
    hit: results.filter(r => r.status === 'ok').length,
    absent: results.filter(r => r.status === 'absent').length,
    unknown: results.filter(r => r.status === 'unknown').length,
    error: results.filter(r => r.status === 'error').length
  };

  log.info(`[mysql监控] 检查完成(${runType === RUN_TYPE_MANUAL ? '手动' : '定时'}) ` +
    `环境 ${summary.total}：有mysql ${summary.hit} / 无 ${summary.absent} / 未知 ${summary.unknown} / 失败 ${summary.error}`);

  return { run_at: runAtSql, summary, results };
}

/**
 * 定时任务入口：只检查 mysql_proc_monitor_target 里的环境
 */
async function runDailyCheck() {
  if (!pool) {
    log.warn('[mysql监控] 未初始化数据库连接，跳过');
    return null;
  }
  const [rows] = await pool.query(
    `SELECT cluster_ip FROM ${productScope.rows('mysql_proc_monitor_target')} WHERE deploy_status IN ('success','partial') ORDER BY id`
  );
  const envIps = rows.map(r => r.cluster_ip);
  if (envIps.length === 0) {
    log.info('[mysql监控] 没有已部署的目标环境，跳过每日检查');
    return null;
  }
  return runCheckForEnvs(envIps, { runType: RUN_TYPE_SCHEDULED });
}

function formatSqlDatetime(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ==================== 接口 ====================

/**
 * 一键部署到选中环境的每个节点
 */
router.post('/api/mysql-monitor/deploy', async (req, res) => {
  try {
    const { env_ips, env_metas } = req.body || {};
    if (!Array.isArray(env_ips) || env_ips.length === 0) {
      return res.status(400).json({ error: '请选择至少一个环境' });
    }

    const cfg = getCfg();
    const scriptContent = readScript(cfg);
    const metaMap = new Map(
      (Array.isArray(env_metas) ? env_metas : [])
        .filter(m => m && m.cluster_ip)
        .map(m => [m.cluster_ip, m])
    );

    log.info(`[mysql监控] 开始部署到 ${env_ips.length} 个环境，目录 ${cfg.remote_dir}`);

    const envResults = [];
    for (const envIp of env_ips) {
      const auth = await getEnvAuth(envIp);
      if (!auth) {
        envResults.push({ env_ip: envIp, status: 'failed', error: '未找到认证信息（密码缺失）', nodes: [] });
        continue;
      }

      let nodeIps;
      try {
        nodeIps = await getEnvNodeIps(envIp);
      } catch (e) {
        envResults.push({ env_ip: envIp, status: 'failed', error: `获取节点列表失败: ${e.message}`, nodes: [] });
        continue;
      }
      if (nodeIps.length === 0) {
        envResults.push({ env_ip: envIp, status: 'failed', error: '环境没有可用节点', nodes: [] });
        continue;
      }

      const settled = await runWithConcurrency(
        nodeIps,
        nodeIp => deployToNode(envIp, nodeIp, auth, cfg, scriptContent),
        cfg.node_concurrency
      );
      const nodes = settled.map((r, i) => r.ok
        ? r.value
        : { node_ip: nodeIps[i], status: 'failed', error: r.error?.message || '部署异常' });

      const okCount = nodes.filter(n => n.status === 'success').length;
      const status = okCount === nodes.length ? 'success' : (okCount === 0 ? 'failed' : 'partial');
      const failedNodes = nodes.filter(n => n.status !== 'success');
      const msg = failedNodes.length
        ? failedNodes.map(n => `${n.node_ip}: ${n.error}`).join('; ')
        : `全部 ${okCount} 个节点部署成功` +
          (cfg.systemd?.enabled !== false ? `（systemd 托管 ${cfg.systemd.service_name}，随节点重启自启）` : '');

      envResults.push({
        env_ip: envIp,
        product_type: auth.productType,
        node_count: nodes.length,
        status,
        error: failedNodes.length ? msg : null,
        nodes
      });

      await upsertTarget(envIp, metaMap.get(envIp), nodeIps, status, msg);
    }

    const successCount = envResults.filter(r => r.status === 'success').length;
    log.info(`[mysql监控] 部署完成: ${successCount}/${envResults.length} 个环境全部节点成功`);

    res.json({
      success: true,
      total: envResults.length,
      success_count: successCount,
      remote_dir: cfg.remote_dir,
      results: envResults
    });
  } catch (error) {
    log.error('[mysql监控] 部署异常:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 记录/更新目标环境
 */
async function upsertTarget(envIp, meta, nodeIps, status, msg) {
  if (!pool) return;
  try {
    await pool.query(
      `INSERT INTO mysql_proc_monitor_target
         (cluster_ip, env_key, env_name, arch, node_ips, deploy_status, deploy_msg, last_deploy_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         env_key = VALUES(env_key), env_name = VALUES(env_name), arch = VALUES(arch),
         node_ips = VALUES(node_ips), deploy_status = VALUES(deploy_status),
         deploy_msg = VALUES(deploy_msg), last_deploy_at = NOW(),
         update_time = CURRENT_TIMESTAMP`,
      [
        envIp,
        meta?.env_key || null,
        meta?.name || null,
        meta?.arch || null,
        nodeIps.join(','),
        status,
        msg || null
      ]
    );
  } catch (e) {
    log.error(`[mysql监控] 记录目标环境失败 ${envIp}: ${e.message}`);
  }
}

/**
 * 立即检查（选中环境，或已部署的全部目标环境）
 */
router.post('/api/mysql-monitor/check', async (req, res) => {
  try {
    const { env_ips } = req.body || {};
    let targets = Array.isArray(env_ips) ? env_ips.filter(Boolean) : [];
    if (targets.length === 0) {
      if (!pool) return res.status(500).json({ error: '数据库未初始化' });
      const [rows] = await pool.query(
        `SELECT cluster_ip FROM ${productScope.rows('mysql_proc_monitor_target')} WHERE deploy_status <> 'failed' ORDER BY id`
      );
      targets = rows.map(r => r.cluster_ip);
    }
    if (targets.length === 0) {
      return res.json({ success: true, run_at: null, summary: { total: 0, hit: 0, absent: 0, unknown: 0, error: 0 }, results: [] });
    }

    const result = await runCheckForEnvs(targets, { runType: RUN_TYPE_MANUAL });
    res.json({ success: true, ...result });
  } catch (error) {
    log.error('[mysql监控] 检查异常:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 监控总览：最新一轮结果 + 目标环境清单
 */
router.get('/api/mysql-monitor/overview', async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ error: '数据库未初始化' });

    const [[latest]] = await pool.query(`SELECT MAX(run_at) AS run_at FROM ${productScope.rows('mysql_proc_check_result')}`);
    const runAt = latest?.run_at || null;

    let rows = [];
    if (runAt) {
      [rows] = await pool.query(
        `SELECT r.cluster_ip, r.node_ip, r.status, r.hits, r.sample, r.error_msg, r.run_type, r.run_at,
                t.env_name, t.arch, t.deploy_status, t.last_deploy_at
           FROM ${productScope.rows('mysql_proc_check_result', 'r')}
           LEFT JOIN ${productScope.rows('mysql_proc_monitor_target', 't')} ON t.cluster_ip = r.cluster_ip
          WHERE r.run_at = ?
          ORDER BY r.cluster_ip, r.node_ip`,
        [runAt]
      );
    }

    // 按环境聚合
    const byEnv = new Map();
    for (const r of rows) {
      if (!byEnv.has(r.cluster_ip)) {
        byEnv.set(r.cluster_ip, {
          cluster_ip: r.cluster_ip,
          env_name: r.env_name || null,
          arch: r.arch || null,
          deploy_status: r.deploy_status || null,
          last_deploy_at: r.last_deploy_at || null,
          run_at: r.run_at,
          run_type: r.run_type,
          status: 'absent',
          total_nodes: 0,
          hit_nodes: [],
          unknown_nodes: [],
          sample: null,
          error_msg: null
        });
      }
      const env = byEnv.get(r.cluster_ip);
      env.total_nodes += 1;
      if (r.status === 'ok') {
        env.hit_nodes.push(r.node_ip);
        if (!env.sample) env.sample = r.sample;
      } else if (r.status === 'unknown' || r.status === 'error') {
        env.unknown_nodes.push(r.node_ip);
        if (!env.error_msg) env.error_msg = r.error_msg;
      }
    }

    for (const env of byEnv.values()) {
      env.status = env.hit_nodes.length > 0
        ? 'ok'
        : (env.unknown_nodes.length > 0 ? 'unknown' : 'absent');
    }

    const [targets] = await pool.query(
      `SELECT cluster_ip, env_name, arch, node_ips, deploy_status, deploy_msg, last_deploy_at
         FROM ${productScope.rows('mysql_proc_monitor_target')} ORDER BY id`
    );

    res.json({
      success: true,
      run_at: runAt ? formatSqlDatetime(new Date(runAt)) : null,
      envs: Array.from(byEnv.values()),
      targets
    });
  } catch (error) {
    log.error('[mysql监控] 查询总览失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 单环境历史（最近 N 轮）
 */
router.get('/api/mysql-monitor/history', async (req, res) => {
  try {
    if (!pool) return res.status(500).json({ error: '数据库未初始化' });
    const { cluster_ip } = req.query;
    if (!cluster_ip) return res.status(400).json({ error: '缺少 cluster_ip' });
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 200);

    const [rows] = await pool.query(
      `SELECT run_at, node_ip, status, hits, sample, error_msg, run_type
         FROM ${productScope.rows('mysql_proc_check_result')}
        WHERE cluster_ip = ?
        ORDER BY run_at DESC, node_ip
        LIMIT ?`,
      [cluster_ip, limit]
    );
    res.json({ success: true, cluster_ip, results: rows });
  } catch (error) {
    log.error('[mysql监控] 查询历史失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

module.exports = {
  init,
  router,
  runDailyCheck,
  runCheckForEnvs,
  // 以下仅供单元测试
  _internal: {
    parseHitsInWindow,
    parseLogTs,
    makeServiceFile,
    setPoolForTest: p => { pool = p; },
    setScriptCacheForTest: c => { scriptCache = c; }
  }
};
