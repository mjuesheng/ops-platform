/**
 * 升级管理模块
 * 提取自 ops.js，提供 HCI 升级相关的所有 API 和后台任务
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const multer = require('multer');
const logger = require('../utils/logger');
const log = logger.createLogger('upgrade');
const config = require('../../config');
const NODE_BIN = config.loadMonitorConfig().node_bin_path || '/usr/local/nodejs/bin/node';
const { getCurrentUser } = require('../api_server/modules/auth');
const { formatMySqlError } = require('../utils/db');
const { parseCookies } = require('../utils/cookie');

// ==================== 状态变量 ====================
const upgradeProcesses = new Map(); // recordId -> child process
const upgradeLogs = new Map();       // recordId -> log content string
const runningVmCheckTasks = new Map(); // taskId -> { child, stdout, stderr, done, code, result }
const downloadTasks = new Map();    // taskId -> { status, progress, downloaded_mb, total_mb, file_path, error }
const upgradeUserAction = new Map(); // recordId -> { action, timestamp }
const upgradeGitlabTokens = new Map(); // recordId -> gitlabToken
let pool = null;
let externalService = null;
let pendingCleanupTimer = null;

// ==================== 常量 ====================
const UPGRADE_STATUS = {
  PENDING: 'pending',
  RUNNING: 'running',
  INTERRUPTED: 'interrupted',
  PAUSED: 'paused',
  COMPLETED: 'completed',
  FAILED: 'failed'
};

const UPGRADE_SCRIPT = path.join(__dirname, '../../scripts/upgrade/hci_auto_upgrade.py');
const FIX_VM_SCRIPT = path.join(__dirname, '../../scripts/upgrade/fix_suspended_vm.js');
const UPGRADE_BASE_DIR = config.loadUpgradePkgConfig().upgrade_pkg?.mount_path || '/var/dfx-ops-console/upgrade_pkg';

/**
 * 获取升级日志目录（在日期目录下）
 * @returns {string} 如 /var/log/dfx-ops-console-debug/2026-05-27/upgrade/
 */
function getUpgradeLogDir() {
  const logger = require('../utils/logger');
  const dateDir = logger.ensureLogDateDir();
  const upgradeDir = path.join(dateDir, 'upgrade');
  if (!fs.existsSync(upgradeDir)) {
    fs.mkdirSync(upgradeDir, { recursive: true });
  }
  return upgradeDir;
}

// ==================== 初始化 ====================
function init(dbPool, extService, { schedulerOwner = true } = {}) {
  pool = dbPool;
  externalService = extService;

  // 确保升级包目录存在（挂载点由 mount_upgrade_pkg.sh 创建）
  if (!fs.existsSync(UPGRADE_BASE_DIR)) {
    fs.mkdirSync(UPGRADE_BASE_DIR, { recursive: true });
    log.warn(`[启动] 升级包目录不存在（挂载失败？），已创建: ${UPGRADE_BASE_DIR}`);
  }

  if (schedulerOwner) {
    // 服务启动时恢复挂起的升级任务
    resumePendingUpgrades().catch(err => log.error('[启动] 恢复挂起升级任务失败:', err?.message || String(err)));

    // 定时清理挂起的升级任务（每 5 分钟检查一次）
    if (pendingCleanupTimer) clearInterval(pendingCleanupTimer);
    pendingCleanupTimer = setInterval(() => {
      cleanupPendingUpgrades().catch(err => log.error('[清理] 清理挂起升级任务失败:', err?.message || String(err)));
    }, 5 * 60 * 1000);
    log.info('[定时任务] 挂起升级清理已启动');
  } else {
    if (pendingCleanupTimer) clearInterval(pendingCleanupTimer);
    pendingCleanupTimer = null;
    log.info('[启动] 外部 worker 负责恢复和清理挂起升级任务');
  }

  return router;
}

function stop() {
  if (pendingCleanupTimer) clearInterval(pendingCleanupTimer);
  pendingCleanupTimer = null;
}

// ==================== 工具函数 ====================

// ==================== 启动恢复 & 定时清理 ====================
async function resumePendingUpgrades() {
  try {
    const [records] = await pool.query(
      'SELECT id, cluster_ip, status, start_time FROM upgrade_record WHERE status = ?',
      [UPGRADE_STATUS.RUNNING]
    );
    if (records.length === 0) {
      log.info('[启动恢复] 没有挂起的升级任务');
      return;
    }
    log.info(`[启动恢复] 发现 ${records.length} 个挂起的升级任务`);
    for (const record of records) {
      if (upgradeProcesses.has(record.id)) continue;
      const hoursSinceStart = (Date.now() - new Date(record.start_time).getTime()) / (1000 * 60 * 60);
      const errorMsg = hoursSinceStart > 1
        ? `服务异常重启，升级超时未完成（已运行${Math.round(hoursSinceStart)}小时）`
        : '服务异常重启';
      try {
        await pool.query(
          'UPDATE upgrade_record SET status = ?, end_time = NOW(), error_msg = ? WHERE id = ?',
          [UPGRADE_STATUS.FAILED, errorMsg, record.id]
        );
        log.warn(`[启动恢复] 升级记录 ${record.id} 标记失败: ${errorMsg}`);
      } catch (e) {
        log.error(`[启动恢复] 更新升级记录 ${record.id} 失败:`, e.message);
      }
    }
  } catch (error) {
    log.error('[启动恢复] 检查升级任务失败:', error?.message || String(error));
  }
}

async function cleanupPendingUpgrades() {
  try {
    const [records] = await pool.query(
      'SELECT id, cluster_ip, status, start_time FROM upgrade_record WHERE status = ?',
      [UPGRADE_STATUS.RUNNING]
    );
    if (records.length === 0) return;
    for (const record of records) {
      if (upgradeProcesses.has(record.id)) continue;
      const hoursSinceStart = (Date.now() - new Date(record.start_time).getTime()) / (1000 * 60 * 60);
      const errorMsg = hoursSinceStart > 1
        ? `升级超时未完成（已运行${Math.round(hoursSinceStart)}小时）`
        : '升级进程已终止';
      try {
        await pool.query(
          'UPDATE upgrade_record SET status = ?, end_time = NOW(), error_msg = ? WHERE id = ?',
          [UPGRADE_STATUS.FAILED, errorMsg, record.id]
        );
        log.warn(`[清理] 升级记录 ${record.id} 标记失败: ${errorMsg}`);
      } catch (e) {
        log.error(`[清理] 更新升级记录 ${record.id} 失败:`, e.message);
      }
    }
  } catch (error) {
    log.error('[清理] 检查升级任务失败:', error?.message || String(error));
  }
}

// ==================== 挂起 VM 检测与修复 ====================
async function checkAndFixSuspendedVMs(clusterIp, username, password) {
  return new Promise((resolve) => {
    log.info(`[挂起VM修复] 开始检测 ${clusterIp}`);
    const env = { ...process.env };
    if (username) env.HCI_UPGRADE_USERNAME = username;
    if (password) env.HCI_UPGRADE_PASSWORD = password;
    env.UPGRADE_LOG_DIR = getUpgradeLogDir();

    const child = spawn(NODE_BIN, [FIX_VM_SCRIPT, clusterIp], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env
    });
    const logFile = path.join(getUpgradeLogDir(), `${clusterIp}.log`);
    const logStream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });

    let stdoutData = '';
    let stderrData = '';

    child.stdout.on('data', (data) => {
      const line = data.toString();
      stdoutData += line;
      logStream.write(line);
      line.trim().split('\n').forEach(l => {
        if (l.trim()) log.info(`[挂起VM修复] ${l.trim()}`);
      });
    });
    child.stderr.on('data', (data) => {
      stderrData += data.toString();
      logStream.write(data.toString());
      log.warn(`[挂起VM修复] stderr: ${data.toString().trim()}`);
    });
    child.on('close', (code) => {
      logStream.end();
      log.info(`[挂起VM修复] 进程结束，退出码=${code}`);
      const result = { hasVms: false, fixed: false, vms: [], error: null };
      if (code !== 0 && code !== null) {
        result.error = `脚本执行失败，退出码 ${code}`;
        resolve(result);
        return;
      }
      const foundMatch = stdoutData.match(/发现 (\d+) 个挂起 VM/);
      const fixedMatch = stdoutData.match(/所有挂起 VM 已关闭/);
      const vmsMatch = stdoutData.match(/\[(\d+)\] (.+?) \(vmid=(\d+)\)/g);
      if (foundMatch) {
        result.hasVms = true;
        if (vmsMatch) {
          vmsMatch.forEach(m => {
            const match = m.match(/\[(\d+)\] (.+?) \(vmid=(\d+)\)/);
            if (match) result.vms.push({ name: match[2], vmid: match[3] });
          });
        }
      }
      if (fixedMatch) result.fixed = true;
      log.info(`[挂起VM修复] 检测结果: hasVms=${result.hasVms}, fixed=${result.fixed}`);
      resolve(result);
    });
    child.on('error', (err) => {
      log.error(`[挂起VM修复] 启动失败: ${err.message}`);
      resolve({ hasVms: false, fixed: false, vms: [], error: err.message });
    });
    setTimeout(() => {
      if (!child.killed) {
        child.kill('SIGTERM');
        log.warn(`[挂起VM修复] 超时，已终止`);
        resolve({ hasVms: false, fixed: false, vms: [], error: '超时' });
      }
    }, 5 * 60 * 1000);
  });
}

// ==================== 文件上传配置 ====================
const upgradeStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPGRADE_BASE_DIR),
  filename: (req, file, cb) => {
    let ext = path.extname(file.originalname).toLowerCase();
    if (ext !== '.pkg') ext = '.pkg';
    const name = path.basename(file.originalname, path.extname(file.originalname));
    cb(null, `${name}_${Date.now()}${ext}`);
  }
});
const uploadUpgrade = multer({
  storage: upgradeStorage,
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.pkg' || file.mimetype === 'application/octet-stream') {
      cb(null, true);
    } else {
      cb(new Error('只支持 .pkg 格式的升级包文件'), false);
    }
  },
  limits: { fileSize: 10 * 1024 * 1024 * 1024 }
});

// ==================== 路由 ====================

// Only apply a product boundary when the caller selected a product in the original platform.
const scopedTools = require('../api_server/modules/platform-upgrade/common');
const downloadProducts = new Map();
async function rememberPackage(product, filename, actor) {
  const pkg=await scopedTools.packageFile(UPGRADE_BASE_DIR,filename);
  await pool.query('INSERT INTO platform_upgrade_package(id,product_code,version,filename,sha256,size_bytes,created_by) VALUES(?,?,?,?,?,?,?)',
    [scopedTools.randomUUID(),product,'历史入口登记',filename,await scopedTools.hashFile(pkg.path),pkg.size,actor || 'legacy']);
}
async function scopedPackages(product) {
  const [list]=await pool.query(`SELECT filename FROM platform_upgrade_package WHERE product_code=? AND retired_at IS NULL
    UNION SELECT r.upgrade_file AS filename FROM upgrade_record r LEFT JOIN env_info e ON r.cluster_ip=e.cluster_ip WHERE ${scopedTools.legacyProductSQL}=?`,[product,product]);
  return new Set(list.filter(row=>row.filename).map(row=>path.basename(row.filename)));
}
router.use('/api/upgrade',async(req,res,next)=>{
  if(!req.productCode)return next();
  const ip=req.query.clusterIp || req.body?.clusterIp;
  const record=req.body?.record_id ?? req.body?.recordId ?? /^\/(?:status|interrupt\/response)\/([^/]+)\/?$/.exec(req.path)?.[1];
  try {
    if(ip && req.path!=='/records'){
      const [found]=await pool.query('SELECT id FROM env_info WHERE cluster_ip=? AND platform_product_code=?',[ip,req.productCode]);
      if(!found.length)return res.status(404).json({code:1,msg:'当前产品没有该环境'});
    }
    if(record!=null){
      if(!/^\d+$/.test(String(record)))return res.status(400).json({code:1,msg:'升级记录号无效'});
      const [found]=await pool.query(`SELECT r.id FROM upgrade_record r LEFT JOIN env_info e ON r.cluster_ip=e.cluster_ip WHERE r.id=? AND ${scopedTools.legacyProductSQL}=?`,[record,req.productCode]);
      if(!found.length)return res.status(404).json({code:1,msg:'当前产品没有该升级记录'});
    }
    if(req.path==='/start' && req.body?.upgrade_file){
      const filename=path.basename(req.body.upgrade_file);
      if(!(await scopedPackages(req.productCode)).has(filename))return res.status(404).json({code:1,msg:'当前产品没有该升级包'});
      req.body.upgrade_file=(await scopedTools.packageFile(UPGRADE_BASE_DIR,filename)).path;
      if(req.body.platform_url && new URL(req.body.platform_url).hostname.replace(/^\[|\]$/g,'')!==ip)return res.status(400).json({code:1,msg:'升级地址与所选环境不一致'});
    }
    next();
  }catch(e){res.status(e.status || 500).json({code:1,msg:'无法读取当前产品的升级数据'});}
});

// 上传升级包
router.post('/api/upgrade/upload', uploadUpgrade.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ code: 1, msg: '未上传文件或文件格式不正确' });
  }
  if(req.productCode)try {await rememberPackage(req.productCode,req.file.filename,req.platformActor?.id);} catch {return res.status(500).json({code:1,msg:'文件已保存，产品登记失败'});}
  res.json({
    code: 0,
    path: req.file.path,
    filename: req.file.filename,
    originalName: req.file.originalname,
    size: req.file.size,
    sizeMB: Math.round(req.file.size / (1024 * 1024) * 100) / 100
  });
});

// 获取已有升级包列表
router.get('/api/upgrade/packages', async (req, res) => {
  try {
    if (!fs.existsSync(UPGRADE_BASE_DIR)) {
      return res.json({ code: 0, packages: [] });
    }
    const allowed=req.productCode?await scopedPackages(req.productCode):null;
    const files = fs.readdirSync(UPGRADE_BASE_DIR)
      .filter(f => f.endsWith('.pkg') && (!allowed || allowed.has(f)))
      .map(f => {
        const filePath = path.join(UPGRADE_BASE_DIR, f);
        const stats = fs.statSync(filePath);
        return {
          filename: f,
          path: filePath,
          sizeMB: Math.round(stats.size / (1024 * 1024) * 100) / 100,
          sizeGB: Math.round(stats.size / (1024 * 1024 * 1024) * 100) / 100,
          mtime: stats.mtime.toISOString()
        };
      })
      .sort((a, b) => new Date(b.mtime) - new Date(a.mtime));
    res.json({ code: 0, packages: files });
  } catch (error) {
    log.error('[升级] 获取升级包列表失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: error.message });
  }
});

// 获取升级记录列表
router.get('/api/upgrade/records', async (req, res) => {
  try {
    const { clusterIp, status } = req.query;
    let sql = 'SELECT * FROM upgrade_record WHERE 1=1';
    const params = [];
    if(req.productCode){sql+=` AND id IN (SELECT r.id FROM upgrade_record r LEFT JOIN env_info e ON r.cluster_ip=e.cluster_ip WHERE ${scopedTools.legacyProductSQL}=?)`;params.push(req.productCode);}
    if (clusterIp) { sql += ' AND cluster_ip = ?'; params.push(clusterIp); }
    if (status) { sql += ' AND status = ?'; params.push(status); }
    sql += ' ORDER BY start_time DESC LIMIT 20';
    const [rows] = await pool.query(sql, params);
    res.json({ code: 0, records: rows });
  } catch (error) {
    log.error('[升级] 查询记录失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: formatMySqlError(error) });
  }
});

// 获取环境升级信息
router.get('/api/upgrade/env-info', async (req, res) => {
  try {
    const { clusterIp } = req.query;
    if (!clusterIp) return res.status(400).json({ code: 1, msg: '缺少clusterIp参数' });
    const cluster = await externalService.hardwareDb.getClusterInfo(clusterIp);
    if (!cluster) return res.status(404).json({ code: 1, msg: '未找到该环境' });
    const envInfo = await externalService.opsDb.getEnvironment(clusterIp);
    const productVersion = envInfo?.product_version || null;
    res.json({
      code: 0,
      cluster: {
        product: cluster.product,
        product_version: productVersion,
        node_count: cluster.node_count,
        user_info: cluster.user_info
      }
    });
  } catch (error) {
    log.error('[升级] 获取环境信息失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: formatMySqlError(error) });
  }
});

// 获取环境认证信息
router.get('/api/upgrade/auth-info', async (req, res) => {
  try {
    const { clusterIp } = req.query;
    if (!clusterIp) return res.status(400).json({ code: 1, msg: '缺少clusterIp参数' });
    const authInfo = await externalService.hardwareDb.getClusterAuthInfo(clusterIp);
    const cluster = await externalService.hardwareDb.getClusterInfo(clusterIp);
    const platformUrl = `https://${clusterIp}`;
    res.json({
      code: 0,
      platformUrl,
      username: authInfo.ssh_user === 'sysadmin' ? 'sysadmin' : 'admin',
      password: authInfo.password || '',
      sshUser: authInfo.ssh_user,
      sshPort: authInfo.ssh_port,
      productType: authInfo.productType
    });
  } catch (error) {
    log.error('[升级] 获取认证信息失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: formatMySqlError(error) });
  }
});

// 预检测挂起虚拟机
// 凭据只从 POST 请求体读取（不放 URL query，避免进入访问日志与浏览器历史）
router.post('/api/upgrade/check-vms', async (req, res) => {
  const { clusterIp, username, password } = req.body || {};
  if (!clusterIp) return res.status(400).json({ code: 1, msg: '缺少clusterIp参数' });

  const taskId = Date.now() + '_' + Math.random().toString(36).slice(2);
  const env = { ...process.env };
  if (username) env.HCI_UPGRADE_USERNAME = username;
  if (password) env.HCI_UPGRADE_PASSWORD = password;
  env.UPGRADE_LOG_DIR = getUpgradeLogDir();

  const child = spawn(NODE_BIN, [FIX_VM_SCRIPT, clusterIp], { env });
  const logFile = path.join(getUpgradeLogDir(), `${clusterIp}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });

  const taskState = { child, stdout: '', stderr: '', done: false, code: null };
  runningVmCheckTasks.set(taskId, taskState);

  child.stdout.on('data', (data) => {
    const line = data.toString();
    logStream.write(line);
    const lines = line.trim().split('\n');
    lines.forEach(l => { if (l.trim()) taskState.stdout += l.trim() + '\n'; });
  });
  child.stderr.on('data', (data) => {
    const trimmed = data.toString().trim();
    if (trimmed) taskState.stderr += trimmed + '\n';
    logStream.write(data.toString());
  });
  child.on('close', (code) => {
    logStream.end();
    taskState.code = code;
    taskState.done = true;
    const result = { hasVms: false, fixed: false, vms: [], error: null };
    if (code !== 0 && code !== null) {
      result.error = `脚本执行失败，退出码 ${code}`;
    } else {
      const foundMatch = taskState.stdout.match(/发现 (\d+) 个挂起 VM/);
      const fixedMatch = taskState.stdout.match(/所有挂起 VM 已关闭/);
      const vmsMatch = taskState.stdout.match(/\[(\d+)\] (.+?) \(vmid=(\d+)\)/g);
      if (foundMatch) {
        result.hasVms = true;
        if (vmsMatch) {
          vmsMatch.forEach(m => {
            const match = m.match(/\[(\d+)\] (.+?) \(vmid=(\d+)\)/);
            if (match) result.vms.push({ name: match[2], vmid: match[3] });
          });
        }
      }
      if (fixedMatch) result.fixed = true;
    }
    taskState.result = result;
  });
  child.on('error', (err) => {
    taskState.done = true;
    taskState.result = { hasVms: false, fixed: false, vms: [], error: err.message };
  });
  setTimeout(() => {
    if (!taskState.done) {
      child.kill('SIGTERM');
      taskState.done = true;
      taskState.result = { hasVms: false, fixed: false, vms: [], error: '超时' };
    }
  }, 5 * 60 * 1000);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let lastLen = 0;
  const interval = setInterval(() => {
    if (!taskState.done && !res.writableEnded) {
      const newOutput = taskState.stdout.slice(lastLen);
      lastLen = taskState.stdout.length;
      if (newOutput) {
        newOutput.split('\n').filter(l => l.trim()).forEach(line => {
          res.write('data: ' + line + '\n\n');
        });
        res.write(': ping\n\n');
      }
    }
    if (taskState.done) {
      clearInterval(interval);
      const r = taskState.result || { hasVms: false, fixed: false, vms: [], error: '未知' };
      res.write('event: done\n');
      res.write('data: ' + JSON.stringify(r) + '\n\n');
      res.end();
      runningVmCheckTasks.delete(taskId);
    }
  }, 500);

  req.on('close', () => {
    clearInterval(interval);
    if (!taskState.done) { child.kill('SIGTERM'); taskState.done = true; }
    runningVmCheckTasks.delete(taskId);
    if (!res.writableEnded) res.end();
  });
});

// 启动升级
router.post('/api/upgrade/start', async (req, res) => {
  try {
    const { clusterIp, upgrade_file, timeout_minutes = 180, username, password, platform_url } = req.body;
    if (!clusterIp || !upgrade_file) {
      return res.status(400).json({ code: 1, msg: '缺少必要参数clusterIp或upgrade_file' });
    }

    let gitlabToken = '';
    try {
      const cookies = parseCookies(req.headers.cookie);
      const tokensStr = cookies['gitlab_tokens'];
      if (tokensStr) {
        const tokensData = JSON.parse(tokensStr);
        const domains = Object.keys(tokensData);
        if (domains.length > 0) {
          gitlabToken = tokensData[domains[0]];
          log.info(`[升级] 从Cookie获取GitLab Token: ${domains[0]}`);
        }
      }
    } catch (e) {
      log.warn('[升级] 解析GitLab Token Cookie失败:', e.message);
    }

    const [existing] = await pool.query(
      'SELECT id FROM upgrade_record WHERE cluster_ip = ? AND status = ?',
      [clusterIp, UPGRADE_STATUS.RUNNING]
    );
    if (existing.length > 0) {
      return res.status(409).json({ code: 1, msg: '该环境已有正在运行中的升级任务' });
    }

    const fixResult = await checkAndFixSuspendedVMs(clusterIp, username, password);
    if (fixResult.hasVms && !fixResult.fixed) {
      return res.status(409).json({
        code: 1,
        msg: `存在挂起状态的虚拟机（${fixResult.vms.map(v => v.name).join(', ')}），修复失败，请手动处理后再试`,
        suspended_vms: fixResult.vms
      });
    }
    if (fixResult.hasVms) {
      log.info(`[升级] ${clusterIp} 挂起 VM 已自动修复`);
    }

    const cluster = await externalService.hardwareDb.getClusterInfo(clusterIp);
    if (!cluster) return res.status(404).json({ code: 1, msg: '未找到该环境' });

    // 获取环境版本（从 env_info 读取，由定时任务从 hardware_db 同步）
    const envInfo = await externalService.opsDb.getEnvironment(clusterIp);
    const envProductVersion = envInfo?.product_version || null;

    // 获取 IDTrust 当前登录用户作为发起人
    const currentUser = getCurrentUser(req);
    const initiatorUsername = currentUser?.userid || null;
    const initiatorName = currentUser?.username || null;
    if (initiatorUsername) {
      log.info(`[升级] 发起人: ${initiatorName}(${initiatorUsername})`);
    }

    const [result] = await pool.query(
      `INSERT INTO upgrade_record (cluster_ip, upgrade_file, timeout_minutes, username, password, platform_url, status, start_time, product, product_version, initiator_username, initiator_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?)`,
      [clusterIp, upgrade_file, timeout_minutes, username || 'admin', password || '', platform_url || null, UPGRADE_STATUS.RUNNING,
       cluster.product, envProductVersion, initiatorUsername, initiatorName]
    );
    const recordId = result.insertId;
    log.info(`[升级] 创建记录 ID=${recordId} 目标=${clusterIp} 文件=${upgrade_file}`);

    spawnUpgradeScript(recordId, clusterIp, upgrade_file, timeout_minutes, username, password, platform_url, gitlabToken);
    res.json({ code: 0, record_id: recordId, msg: '升级已启动' });
  } catch (error) {
    log.error('[升级] 启动失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: formatMySqlError(error) });
  }
});

// 暂停升级
router.post('/api/upgrade/pause', async (req, res) => {
  try {
    const { recordId } = req.body;
    if (!recordId) return res.status(400).json({ code: 1, msg: '缺少recordId参数' });
    const [rows] = await pool.query('SELECT * FROM upgrade_record WHERE id = ?', [recordId]);
    if (rows.length === 0) return res.status(404).json({ code: 1, msg: '未找到升级记录' });
    const record = rows[0];
    const proc = upgradeProcesses.get(recordId);
    if (proc) {
      proc.kill('SIGTERM');
      upgradeProcesses.delete(recordId);
      log.info(`[升级] 已发送停止信号给进程 recordId=${recordId}`);
    }
    await pool.query(
      'UPDATE upgrade_record SET status = ?, end_time = NOW(), error_msg = ? WHERE id = ?',
      [UPGRADE_STATUS.PAUSED, '用户手动暂停', recordId]
    );
    await sendUpgradePauseNotification(record);
    res.json({ code: 0, msg: '已暂停升级' });
  } catch (error) {
    log.error('[升级] 暂停失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: formatMySqlError(error) });
  }
});

// 查询升级状态
router.get('/api/upgrade/status/:id', async (req, res) => {
  try {
    const id = req.params.id;
    const [rows] = await pool.query('SELECT * FROM upgrade_record WHERE id = ?', id);
    if (rows.length === 0) return res.status(404).json({ code: 1, msg: '未找到升级记录' });
    const record = rows[0];
    const logContent = upgradeLogs.get(parseInt(id)) || '';
    record.log_content = logContent;
    if (record.status === UPGRADE_STATUS.INTERRUPTED) {
      const pendingAction = upgradeUserAction.get(parseInt(id));
      record.pending_action = pendingAction ? pendingAction.action : null;
    }
    res.json({ code: 0, data: record });
  } catch (error) {
    res.status(500).json({ code: 1, msg: error.message });
  }
});

// 设置升级中断
router.post('/api/upgrade/interrupt', async (req, res) => {
  try {
    const { record_id, step, reason, options } = req.body;
    if (!record_id) return res.status(400).json({ code: 1, msg: '缺少record_id' });
    const optionsJson = options ? JSON.stringify(options) : '["retry"]';
    await pool.query(
      `UPDATE upgrade_record SET status = ?, interrupt_step = ?, interrupt_reason = ?, interrupt_options = ? WHERE id = ?`,
      [UPGRADE_STATUS.INTERRUPTED, step, reason, optionsJson, record_id]
    );
    upgradeUserAction.delete(record_id);
    log.info(`[升级] 中断 recordId=${record_id} step=${step} reason=${reason}`);
    res.json({ code: 0, msg: '已设置中断状态' });
  } catch (error) {
    log.error('[升级] 设置中断失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: formatMySqlError(error) });
  }
});

// 用户响应中断
router.post('/api/upgrade/interrupt/respond', async (req, res) => {
  try {
    const { record_id, action } = req.body;
    if (!record_id || !action) return res.status(400).json({ code: 1, msg: '缺少参数' });
    upgradeUserAction.set(record_id, { action, timestamp: Date.now() });
    if (action === 'cancel') {
      await pool.query(
        `UPDATE upgrade_record SET status = ?, end_time = NOW(), error_msg = ? WHERE id = ?`,
        [UPGRADE_STATUS.FAILED, '用户取消升级', record_id]
      );
    } else {
      await pool.query(
        `UPDATE upgrade_record SET status = ?, interrupt_step = NULL, interrupt_reason = NULL WHERE id = ?`,
        [UPGRADE_STATUS.RUNNING, record_id]
      );
    }
    log.info(`[升级] 用户响应中断 recordId=${record_id} action=${action}`);
    res.json({ code: 0, msg: '已响应' });
  } catch (error) {
    log.error('[升级] 响应中断失败:', formatMySqlError(error));
    res.status(500).json({ code: 1, msg: formatMySqlError(error) });
  }
});

// 获取用户中断响应（脚本轮询）
router.get('/api/upgrade/interrupt/response/:id', async (req, res) => {
  try {
    const recordId = parseInt(req.params.id);
    const action = upgradeUserAction.get(recordId);
    if (action) {
      upgradeUserAction.delete(recordId);
      res.json({ code: 0, action: action.action, timestamp: action.timestamp });
    } else {
      res.json({ code: 0, action: null });
    }
  } catch (error) {
    res.status(500).json({ code: 1, msg: error.message });
  }
});

// 从URL下载升级包
router.post('/api/upgrade/download', async (req, res) => {
  try {
    const { url } = req.body;
    if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      return res.status(400).json({ code: 1, msg: '无效的下载链接' });
    }
    const taskId = `dl_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const filename = url.split('/').pop() || `upgrade_${Date.now()}.pkg`;
    const scopedName=req.productCode?scopedTools.fileName(filename):filename;
    const destPath = path.join(UPGRADE_BASE_DIR, scopedName);
    if(req.productCode && fs.existsSync(destPath))return res.status(409).json({code:1,msg:'同名文件已存在'});
    if(req.productCode)downloadProducts.set(taskId,req.productCode);

    downloadTasks.set(taskId, {
      status: 'downloading',
      progress: 0,
      downloaded_mb: 0,
      total_mb: 0,
      file_path: '',
      error: null
    });
    downloadUpgradeFile(taskId, url, destPath);
    res.json({ code: 0, task_id: taskId });
  } catch (error) {
    log.error('[下载] 启动下载失败:', error.message);
    res.status(500).json({ code: 1, msg: error.message });
  }
});

// 获取下载进度
router.get('/api/upgrade/download/progress', async (req, res) => {
  try {
    const { task_id } = req.query;
    if (!task_id) return res.status(400).json({ code: 1, msg: '缺少task_id' });
    const task = downloadTasks.get(task_id);
    if (!task || (req.productCode && downloadProducts.get(task_id)!==req.productCode)) return res.status(404).json({ code: 1, msg: '下载任务不存在或已过期' });
    res.json({ code: 0, data: task });
  } catch (error) {
    res.status(500).json({ code: 1, msg: error.message });
  }
});

// ==================== 下载实现 ====================
const { spawn: spawnCurl } = require('child_process');
function downloadUpgradeFile(taskId, url, destPath) {
  const task = downloadTasks.get(taskId);
  if (!task) return;
  let totalSize = 0;
  let downloadStarted = false;

  const headCurl = spawnCurl('curl', ['-sI', '-L', url]);
  let headOutput = '';
  headCurl.stdout.on('data', (data) => { headOutput += data.toString(); });
  headCurl.stderr.on('data', (data) => { headOutput += data.toString(); });
  headCurl.on('close', () => {
    const clMatch = headOutput.match(/[Cc]ontent-[Ll]ength:\s*(\d+)/);
    if (clMatch && clMatch[1]) {
      totalSize = parseInt(clMatch[1]) || 0;
      log.info(`[下载] HEAD获取大小 taskId=${taskId} totalSize=${totalSize}`);
      downloadTasks.set(taskId, { ...task, total_mb: Math.round(totalSize / (1024 * 1024) * 100) / 100 });
    }
    if (!downloadStarted) {
      downloadStarted = true;
      doDownload();
    }
  });

  function doDownload() {
    const curl = spawnCurl('curl', ['-L', '-o', destPath, '-s', url], { stdio: ['ignore', 'pipe', 'pipe'] });
    log.info(`[下载] 启动 curl taskId=${taskId} totalSize=${totalSize}`);

    const progressInterval = setInterval(() => {
      if (!downloadTasks.has(taskId)) {
        clearInterval(progressInterval);
        return;
      }
      try {
        const stats = fs.existsSync(destPath) ? fs.statSync(destPath) : null;
        if (stats && stats.size > 0) {
          const downloadedBytes = stats.size;
          let progress = 0;
          if (totalSize > 0) {
            progress = Math.round((downloadedBytes / totalSize) * 100);
            progress = Math.min(progress, 99);
          }
          const downloadedMB = Math.round(downloadedBytes / (1024 * 1024) * 100) / 100;
          const totalMB = totalSize > 0 ? Math.round(totalSize / (1024 * 1024) * 100) / 100 : downloadedMB;
          downloadTasks.set(taskId, {
            ...downloadTasks.get(taskId),
            progress: progress,
            downloaded_mb: downloadedMB,
            total_mb: totalMB,
            status: 'downloading'
          });
        }
      } catch (e) { /* ignore */ }
    }, 200);

    curl.on('close', async (code) => {
      clearInterval(progressInterval);
      if (code === 0) {
        try {
          const stats = fs.statSync(destPath);
          const sizeMB = Math.round(stats.size / (1024 * 1024) * 100) / 100;
          if (totalSize === 0) totalSize = stats.size;
          if (downloadProducts.has(taskId)) {
            try { await rememberPackage(downloadProducts.get(taskId), path.basename(destPath)); }
            catch (e) {
              log.error(`[下载] 完成但产品登记失败 taskId=${taskId}: ${e.message}`);
              downloadTasks.set(taskId, { status: 'failed', error: `下载完成但产品登记失败：${e.message}` });
              return;
            }
          }
          downloadTasks.set(taskId, {
            status: 'completed',
            progress: 100,
            downloaded_mb: sizeMB,
            total_mb: Math.round(totalSize / (1024 * 1024) * 100) / 100,
            file_path: destPath,
            error: null
          });
          log.info(`[下载] 完成 taskId=${taskId} size=${sizeMB}MB`);
        } catch (e) {
          downloadTasks.set(taskId, { status: 'failed', error: `文件不存在或状态异常：${e.message}` });
        }
      } else {
        downloadTasks.set(taskId, {
          status: 'failed', progress: 0, downloaded_mb: 0, total_mb: 0, file_path: '', error: `curl退出码: ${code}`
        });
        log.error(`[下载] 失败 taskId=${taskId} code=${code}`);
      }
    });
    curl.on('error', (err) => {
      clearInterval(progressInterval);
      downloadTasks.set(taskId, { status: 'failed', progress: 0, downloaded_mb: 0, total_mb: 0, file_path: '', error: err.message });
      log.error(`[下载] 异常 taskId=${taskId}:`, err.message);
    });
  }

  setTimeout(() => { downloadTasks.delete(taskId); downloadProducts.delete(taskId); }, 600000);
}

// ==================== 启动升级脚本 ====================
function spawnUpgradeScript(recordId, clusterIp, upgradeFile, timeoutMinutes, username, password, platformUrl, gitlabToken) {
  if (gitlabToken) {
    upgradeGitlabTokens.set(recordId, gitlabToken);
    log.info(`[升级] recordId=${recordId} 已存储GitLab Token`);
  }

  const env = {
    ...process.env,
    HCI_UPGRADE_CLUSTER_IP: clusterIp,
    HCI_UPGRADE_FILE: upgradeFile,
    HCI_UPGRADE_TIMEOUT: String(timeoutMinutes * 60 * 1000),
    HCI_UPGRADE_USERNAME: username || 'admin',
    HCI_UPGRADE_PASSWORD: password || '',
    HCI_UPGRADE_URL: platformUrl || `https://${clusterIp}`,
    UPGRADE_RECORD_ID: String(recordId),
    API_BASE: `http://localhost:${config.port || 8099}`
  };

  const child = spawn('python3', [UPGRADE_SCRIPT], {
    env,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const logFile = path.join(getUpgradeLogDir(), `${clusterIp}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf8' });

  upgradeProcesses.set(recordId, child);
  upgradeLogs.set(recordId, '');
  log.info(`[升级] 启动脚本子进程 recordId=${recordId} pid=${child.pid}`);
  log.info(`[升级] 日志文件: ${logFile}`);

  let stdoutData = '';
  child.stdout.on('data', (data) => {
    const line = data.toString();
    stdoutData += line;
    upgradeLogs.set(recordId, (upgradeLogs.get(recordId) || '') + line);
    log.info(`[升级:${recordId}] ${line.trim()}`);
    logStream.write(line);
  });
  child.stderr.on('data', (data) => {
    const line = data.toString();
    log.warn(`[升级:${recordId} stderr] ${line.trim()}`);
    logStream.write(line);
  });

  child.on('close', async (code) => {
    upgradeProcesses.delete(recordId);
    logStream.end();
    const finalStatus = code === 0 ? UPGRADE_STATUS.COMPLETED : UPGRADE_STATUS.FAILED;
    const errorMsg = code !== 0 ? `脚本退出码: ${code}` : null;
    const finalLog = upgradeLogs.get(recordId) || stdoutData;
    try {
      await pool.query(
        'UPDATE upgrade_record SET status = ?, end_time = NOW(), error_msg = ?, log_content = ? WHERE id = ?',
        [finalStatus, errorMsg, finalLog, recordId]
      );
      log.info(`[升级] recordId=${recordId} 已结束 status=${finalStatus}`);
      sendUpgradeNotification(recordId, clusterIp, upgradeFile, finalStatus, errorMsg);
    } catch (e) {
      log.error(`[升级] 更新状态失败 recordId=${recordId}:`, e.message);
    }
  });

  child.on('error', async (err) => {
    upgradeProcesses.delete(recordId);
    logStream.end();
    log.error(`[升级] 子进程异常 recordId=${recordId}:`, err.message);
    try {
      await pool.query(
        'UPDATE upgrade_record SET status = ?, end_time = NOW(), error_msg = ?, log_content = ? WHERE id = ?',
        [UPGRADE_STATUS.FAILED, err.message, upgradeLogs.get(recordId) || '', recordId]
      );
      sendUpgradeNotification(recordId, clusterIp, upgradeFile, UPGRADE_STATUS.FAILED, err.message);
    } catch (e) {
      log.error(`[升级] 更新状态失败 recordId=${recordId}:`, e.message);
    }
  });

  const logSaveInterval = setInterval(async () => {
    if (!upgradeProcesses.has(recordId)) {
      clearInterval(logSaveInterval);
      return;
    }
    const currentLog = upgradeLogs.get(recordId) || '';
    try {
      await pool.query(
        'UPDATE upgrade_record SET log_content = ? WHERE id = ?',
        [currentLog, recordId]
      );
    } catch (e) {
      log.warn(`[升级] 保存日志失败 recordId=${recordId}:`, e.message);
    }
  }, 30000);
  return child;
}

// ==================== 通知 ====================
async function sendUpgradeNotification(recordId, clusterIp, upgradeFile, status, errorMsg) {
  try {
    const alertModule = externalService.alert;
    if (!alertModule) return;
    const DimAlert = alertModule.DimAlert;
    if (!DimAlert) return;
    const alertConfig = alertModule.loadAlertConfig ? alertModule.loadAlertConfig() : null;
    const upgradeCfg = alertConfig?.modules?.upgrade;
    if (!upgradeCfg?.enabled) return;

    const success = status === UPGRADE_STATUS.COMPLETED;
    if (success && !upgradeCfg.notify_on_success) return;
    if (!success && !upgradeCfg.notify_on_failure) return;

    // 查询记录的发起人信息
    const [rows] = await pool.query(
      'SELECT initiator_username, initiator_name FROM upgrade_record WHERE id = ?', [recordId]
    );
    const record = rows[0] || {};
    const initiatorUsername = record.initiator_username;
    const initiatorName = record.initiator_name;

    const statusEmoji = success ? '✅' : '❌';
    const statusText = success ? '成功' : '失败';
    const errorText = !success && errorMsg ? `\n**错误**: ${errorMsg}` : '';
    const filename = path.basename(upgradeFile);
    const timeStr = new Date().toLocaleString('zh-CN');
    const operatorStr = initiatorName
      ? `${initiatorName}(${initiatorUsername || '未知工号'})`
      : '未知用户';

    const message = `### ${statusEmoji} HCI 升级通知

**环境IP**: ${clusterIp}
**操作人**: ${operatorStr}
**升级时间**: ${timeStr}
**状态**: ${statusText}
**升级包**: ${filename}${errorText}
**记录ID**: ${recordId}`;

    // 优先用 IDTrust 用户（initiator）发 DIM 通知
    if (initiatorUsername) {
      try {
        const dim = new DimAlert();
        const userId = await dim.getUserIdByUsername(initiatorUsername);
        const channelId = await dim.createMeet(userId);
        await dim.sendMessage(channelId, message);
        log.info(`[升级通知] recordId=${recordId} 已通知操作人 ${initiatorName}(${initiatorUsername})`);
        upgradeGitlabTokens.delete(recordId);
        return;
      } catch (e) {
        log.warn(`[升级通知] IDTrust用户 ${initiatorUsername} DIM通知失败，降级到GitLab: ${e.message}`);
      }
    }

    // 降级：尝试 GitLab Token
    let gitlabToken = upgradeGitlabTokens.get(recordId);
    if (!gitlabToken) {
      gitlabToken = config.loadGitlabConfig().gitlab?.token;
    }
    if (!gitlabToken) {
      log.warn(`[升级通知] recordId=${recordId} 无IDTrust用户且无GitLab Token，跳过通知`);
      return;
    }

    const gitlabBaseUrl = config.loadGitlabConfig().gitlab?.base_url;
    let gitlabUserInfo;
    try {
      gitlabUserInfo = await externalService.gitlab.getCurrentUser(gitlabToken, gitlabBaseUrl);
    } catch (e) {
      log.warn(`[升级通知] recordId=${recordId} Token无效或获取用户失败: ${e.message}`);
      upgradeGitlabTokens.delete(recordId);
      return;
    }

    const tokenUsername = gitlabUserInfo.username;
    const tokenUserName = gitlabUserInfo.name || gitlabUserInfo.username;
    const dim = new DimAlert();
    await dim.sendToUser(tokenUsername, message);
    log.info(`[升级通知] recordId=${recordId} 已通知(GitLab降级) ${tokenUserName}(${tokenUsername})`);
    upgradeGitlabTokens.delete(recordId);
  } catch (err) {
    upgradeGitlabTokens.delete(recordId);
    log.error(`[升级通知] recordId=${recordId} 发送失败:`, err.message);
  }
}

async function sendUpgradePauseNotification(record) {
  try {
    const alertModule = require('../export_service/alert');
    const alertConfig = alertModule.loadAlertConfig();
    if (!alertConfig.enabled || !alertConfig.dim?.bot_id) {
      log.warn('[升级通知] DIM未配置，跳过通知');
      return;
    }
    const dimAlert = new alertModule.DimAlert();
    const message = `【升级暂停通知】
环境: ${record.cluster_ip}
产品: ${record.product || 'HCI'}
版本: ${record.product_version || '-'}
开始时间: ${record.start_time}
文件: ${record.upgrade_file}
状态: 已暂停`;

    if (record.initiator_username) {
      try {
        const userId = await dimAlert.getUserIdByUsername(record.initiator_username);
        const channelId = await dimAlert.createMeet(userId);
        await dimAlert.sendMessage(channelId, message);
        log.info(`[升级通知] 已通知操作人 ${record.initiator_name}(${record.initiator_username})`);
      } catch (e) {
        log.warn(`[升级通知] 操作人 ${record.initiator_username} 通知失败:`, e.message);
      }
    } else if (record.user_info) {
      try {
        const userId = await dimAlert.getUserIdByUsername(record.user_info);
        const channelId = await dimAlert.createMeet(userId);
        await dimAlert.sendMessage(channelId, message);
        log.info(`[升级通知] 已通知用户 ${record.user_info}`);
      } catch (e) {
        log.warn(`[升级通知] 通知用户 ${record.user_info} 失败:`, e.message);
      }
    }
    if (alertConfig.default_channel) {
      try {
        const [teamName, channelName] = alertConfig.default_channel.split('/');
        const channelId = await dimAlert.getChannelIdByName(teamName, channelName);
        await dimAlert.sendMessage(channelId, message);
      } catch (e) {
        log.warn(`[升级通知] 发送频道通知失败:`, e.message);
      }
    }
  } catch (err) {
    log.error('[升级通知] DIM通知发送失败:', err.message);
  }
}

/** 新升级中心与原单机界面复用进程和中断交互；批次关联成功后才启动脚本。 */
async function launchManagedHci({ clusterIp, file, username, password, actor, version, product, claim }) {
  const [running] = await pool.query("SELECT id FROM upgrade_record WHERE cluster_ip=? AND status IN ('running','interrupted') LIMIT 1", [clusterIp]);
  if (running.length) throw new Error('该环境已有活动升级任务');
  const checked = await checkAndFixSuspendedVMs(clusterIp, username, password);
  if (checked.error) throw new Error('环境就绪检查失败');
  if (checked.hasVms && !checked.fixed) throw new Error('挂起的虚拟机需要人工处理');
  if (!await externalService.hardwareDb.getClusterInfo(clusterIp)) throw new Error('硬件库中找不到所选目标');
  const url = 'https://' + (clusterIp.includes(':') ? '[' + clusterIp + ']' : clusterIp);
  const [created] = await pool.query(
    `INSERT INTO upgrade_record (cluster_ip,upgrade_file,timeout_minutes,username,platform_url,status,start_time,product,product_version,initiator_username)
     VALUES (?,?,180,?,?,'running',NOW(),?,?,?)`, [clusterIp,file,username,url,product,version,actor]);
  try {
    await claim(created.insertId);
    const child=spawnUpgradeScript(created.insertId,clusterIp,file,180,username,password,url,'');
    // The batch slot remains occupied while the legacy process is active.
    await new Promise(resolve=>child.once('close',resolve));
  } catch (error) {
    await pool.query("UPDATE upgrade_record SET status='failed', end_time=NOW(), error_msg='批次启动未完成' WHERE id=?", [created.insertId]);
    throw error;
  }
}

function cancelManagedHci(id) {
  const child = upgradeProcesses.get(Number(id));
  return Boolean(child && child.kill('SIGTERM'));
}

// ==================== 导出 ====================
module.exports = {
  init,
  stop,
  router,
  launchManagedHci,
  cancelManagedHci,
  UPGRADE_STATUS
};
