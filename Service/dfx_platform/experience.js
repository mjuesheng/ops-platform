/**
 * 经验库模块
 * 管理问题诊断脚本和经验
 */

const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const config = require('../../config');
const hardwareDb = require('../export_service/hardware_db');

const logger = require('../utils/logger');
const log = logger.createLogger('experience');

// 脚本目录
const SCRIPTS_DIR = path.join(__dirname, '../../scripts/inspection');

// 数据库连接池
let pool = null;

function init(dbPool) {
  pool = dbPool;
}

/**
 * 获取经验库列表
 */
router.get('/api/experience/list', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM experience_library ORDER BY update_time DESC'
    );
    res.json({ data: rows });
  } catch (error) {
    log.error('[经验库] 获取列表失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取可用脚本列表
 * 注意：必须在 /api/experience/:id 之前定义，否则会被 :id 匹配
 */
router.get('/api/experience/scripts', async (req, res) => {
  try {
    if (!fs.existsSync(SCRIPTS_DIR)) {
      fs.mkdirSync(SCRIPTS_DIR, { recursive: true });
    }

    const files = fs.readdirSync(SCRIPTS_DIR).filter(f => {
      const stat = fs.statSync(path.join(SCRIPTS_DIR, f));
      return stat.isFile() && (f.endsWith('.sh') || f.endsWith('.py'));
    });

    res.json({ data: files });
  } catch (error) {
    log.error('[经验库] 获取脚本列表失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 保存脚本文件
 */
router.post('/api/experience/scripts', async (req, res) => {
  try {
    const { filename, content } = req.body;

    if (!filename || !content) {
      return res.status(400).json({ error: '缺少文件名或内容' });
    }

    // 安全检查：只允许.sh和.py后缀
    if (!filename.endsWith('.sh') && !filename.endsWith('.py')) {
      return res.status(400).json({ error: '只支持 .sh 和 .py 脚本' });
    }

    // 安全检查：文件名不能包含路径
    const safeName = path.basename(filename);
    if (safeName !== filename) {
      return res.status(400).json({ error: '文件名不能包含路径' });
    }

    if (!fs.existsSync(SCRIPTS_DIR)) {
      fs.mkdirSync(SCRIPTS_DIR, { recursive: true });
    }

    const scriptPath = path.join(SCRIPTS_DIR, safeName);
    fs.writeFileSync(scriptPath, content, 'utf8');

    log.info(`[经验库] 保存脚本: ${safeName}`);
    res.json({ success: true, filename: safeName });
  } catch (error) {
    log.error('[经验库] 保存脚本失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 读取脚本内容
 */
router.get('/api/experience/scripts/:filename', async (req, res) => {
  try {
    const filename = path.basename(req.params.filename);
    const scriptPath = path.join(SCRIPTS_DIR, filename);

    if (!fs.existsSync(scriptPath)) {
      return res.status(404).json({ error: '脚本不存在' });
    }

    const content = fs.readFileSync(scriptPath, 'utf8');
    res.json({ filename, content });
  } catch (error) {
    log.error('[经验库] 读取脚本失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取单个经验详情
 */
router.get('/api/experience/:id', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM experience_library WHERE id = ?',
      [req.params.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: '经验不存在' });
    }
    res.json({ data: rows[0] });
  } catch (error) {
    log.error('[经验库] 获取详情失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 新增经验
 */
router.post('/api/experience', async (req, res) => {
  try {
    const { name, problem_pattern, script_file, script_command, script_description, script_params, log_type_filter, tags, enabled, script_filename, script_content } = req.body;

    if (!name || !problem_pattern || !script_description) {
      return res.status(400).json({ error: '缺少必填字段' });
    }

    if (!script_file && !script_command && !script_content) {
      return res.status(400).json({ error: '请提供脚本文件或脚本命令' });
    }

    // 如果有脚本内容，先插入获取 ID，再保存脚本文件
    let savedScriptFile = script_file || null;
    if (script_content && !script_file) {
      // 确保目录存在
      if (!fs.existsSync(SCRIPTS_DIR)) {
        fs.mkdirSync(SCRIPTS_DIR, { recursive: true });
      }

      // 先插入记录获取 ID
      const [result] = await pool.query(
        `INSERT INTO experience_library
         (name, problem_pattern, script_file, script_command, script_description, script_params, log_type_filter, tags, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, JSON.stringify(problem_pattern), null, script_command || null, script_description,
         JSON.stringify(script_params || []), log_type_filter || '', tags || '', enabled ?? 1]
      );

      const expId = result.insertId;

      // 保存脚本文件，命名为 {id}.原文件名
      const safeFilename = script_filename ? path.basename(script_filename) : `script_${expId}.sh`;
      const scriptPath = path.join(SCRIPTS_DIR, `${expId}.${safeFilename}`);
      // script_content 可以是普通文本或 base64 编码
      let fileContent = script_content;
      try {
        fileContent = Buffer.from(script_content, 'base64');
      } catch {
        fileContent = script_content;
      }
      fs.writeFileSync(scriptPath, fileContent);
      savedScriptFile = `${expId}.${safeFilename}`;

      // 更新记录，填入 script_file
      await pool.query(
        `UPDATE experience_library SET script_file = ? WHERE id = ?`,
        [savedScriptFile, expId]
      );

      log.info(`[经验库] 新增经验: ${name} (ID=${expId}), 脚本: ${savedScriptFile}`);
      return res.json({ success: true, id: expId, script_file: savedScriptFile });
    }

    // 没有脚本内容时的原有逻辑
    const [result] = await pool.query(
      `INSERT INTO experience_library
       (name, problem_pattern, script_file, script_command, script_description, script_params, log_type_filter, tags, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [name, JSON.stringify(problem_pattern), script_file || null, script_command || null, script_description,
       JSON.stringify(script_params || []), log_type_filter || '', tags || '', enabled ?? 1]
    );

    log.info(`[经验库] 新增经验: ${name} (ID=${result.insertId})`);
    res.json({ success: true, id: result.insertId });
  } catch (error) {
    log.error('[经验库] 新增失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 更新经验
 */
router.put('/api/experience/:id', async (req, res) => {
  try {
    const { name, problem_pattern, script_file, script_command, script_description, script_params, log_type_filter, tags, enabled } = req.body;

    const [result] = await pool.query(
      `UPDATE experience_library SET
       name = ?, problem_pattern = ?, script_file = ?, script_command = ?, script_description = ?,
       script_params = ?, log_type_filter = ?, tags = ?, enabled = ?
       WHERE id = ?`,
      [name, JSON.stringify(problem_pattern), script_file || null, script_command || null, script_description,
       JSON.stringify(script_params || []), log_type_filter || '', tags || '', enabled ?? 1, req.params.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '经验不存在' });
    }

    log.info(`[经验库] 更新经验: ${name} (ID=${req.params.id})`);
    res.json({ success: true });
  } catch (error) {
    log.error('[经验库] 更新失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 删除经验
 */
router.delete('/api/experience/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM experience_library WHERE id = ?',
      [req.params.id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '经验不存在' });
    }

    log.info(`[经验库] 删除经验 ID=${req.params.id}`);
    res.json({ success: true });
  } catch (error) {
    log.error('[经验库] 删除失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 根据日志匹配经验
 * @param {Object} log - 巡检日志对象
 * @returns {Array} 匹配的经验列表
 */
async function matchExperience(log) {
  try {
    const [experiences] = await pool.query(
      'SELECT * FROM experience_library WHERE enabled = 1'
    );

    const matched = [];
    for (const exp of experiences) {
      try {
      const pattern = JSON.parse(exp.problem_pattern);
      let isMatch = true;

      // 检查日志类型
      if (pattern.log_type && log.log_type !== pattern.log_type) {
        isMatch = false;
      }

      // 检查日志类型过滤字段
      if (exp.log_type_filter && log.log_type !== exp.log_type_filter) {
        isMatch = false;
      }

      // 检查描述匹配（支持正则或包含匹配）
      if (pattern.description_pattern) {
        const desc = log.description || '';
        if (pattern.description_regex) {
          const regex = new RegExp(pattern.description_pattern, 'i');
          if (!regex.test(desc)) isMatch = false;
        } else {
          if (!desc.includes(pattern.description_pattern)) isMatch = false;
        }
      }

      // 检查操作类型
      if (pattern.type) {
        const logType = log.type || log.action || '';
        if (logType !== pattern.type && !logType.includes(pattern.type)) {
          isMatch = false;
        }
      }

      // 检查状态
      if (pattern.state) {
        const logState = log.state || log.status || '';
        if (logState !== pattern.state) {
          isMatch = false;
        }
      }

      if (isMatch) {
        matched.push({
          id: exp.id,
          name: exp.name,
          script_command: exp.script_command,
          script_description: exp.script_description,
          script_params: JSON.parse(exp.script_params || '[]'),
          tags: exp.tags
        });
      }
      } catch (e) {
        log.warn(`[经验库] 经验 ${exp.id} 规则无效，已跳过: ${e.message}`);
      }
    }

    return matched;
  } catch (error) {
    log.error('[经验库] 匹配失败:', error.message);
    return [];
  }
}

/**
 * 获取日志匹配的建议脚本
 */
router.post('/api/experience/match', async (req, res) => {
  try {
    const logData = req.body;
    const matched = await matchExperience(logData);
    res.json({ data: matched });
  } catch (error) {
    log.error('[经验库] 匹配失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 执行经验脚本
 * 通过SSH在指定节点执行本地脚本
 */
router.post('/api/experience/execute', async (req, res) => {
  try {
    const { experience_id, env_ip, node_ip, inspection_id, log_id, params } = req.body;

    let environment;
    if (req.productCode) {
      const [envs] = await pool.query('SELECT cluster_ip,collect_ips FROM env_info WHERE cluster_ip=? AND platform_product_code=?',
        [env_ip, req.productCode]);
      environment = envs[0];
      if (!environment) return res.status(404).json({ error: '当前产品没有该环境' });
      if (inspection_id || log_id) {
        if (!inspection_id) return res.status(400).json({ error: '缺少巡检编号' });
        const [records] = await pool.query('SELECT 1 FROM inspection_result r WHERE r.id=? AND r.env_ip=? AND r.platform_product_code=?'
          + (log_id ? ' AND EXISTS (SELECT 1 FROM inspection_log l WHERE l.inspection_id=r.id AND l.id=?)' : ''),
          log_id ? [inspection_id, env_ip, req.productCode, log_id] : [inspection_id, env_ip, req.productCode]);
        if (!records.length) return res.status(404).json({ error: '当前产品环境没有该巡检记录' });
      }
    }

    // 获取经验详情
    const [expRows] = await pool.query(
      'SELECT * FROM experience_library WHERE id = ?',
      [experience_id]
    );
    if (expRows.length === 0) {
      return res.status(404).json({ error: '经验不存在' });
    }

    const experience = expRows[0];

    // 获取环境认证信息
    const authInfo = await hardwareDb.getClusterAuthInfo(env_ip);
    log.info(`[经验库] authInfo详情: ${JSON.stringify(authInfo)}`);

    if (!authInfo.password) {
      return res.status(400).json({ error: '未找到环境密码' });
    }

    // SSH密码需要加上 sangfornetwork 后缀（HCI/SCP通用规则）
    const sshPassword = authInfo.password.includes('sangfornetwork')
      ? authInfo.password
      : `${authInfo.password}sangfornetwork`;

    let sshUser = authInfo.ssh_user || 'root';
    let sshPort = authInfo.ssh_port || 22;
    let targetNode = node_ip || authInfo.nodeIp || env_ip;

    if (environment && node_ip && node_ip !== env_ip && node_ip !== authInfo.nodeIp) {
      const configured = String(environment.collect_ips || '').split(',').map(ip => ip.trim());
      if (!configured.includes(node_ip)) {
        const cluster = await hardwareDb.getClusterProductAndNodeList(env_ip)
          || await hardwareDb.getClusterProductAndNodeListByManageIp(env_ip);
        const nodes = String(cluster?.node_list || '').split(',').map(ip => ip.trim());
        if (!nodes.includes(node_ip)) return res.status(404).json({ error: '该环境没有此节点' });
      }
    }

    log.info(`[经验库] 执行脚本: ${experience.name} on ${targetNode}`);
    log.info(`[经验库] SSH配置: user=${sshUser}, port=${sshPort}, nodeIp=${authInfo.nodeIp}, productType=${authInfo.productType}`);

    // 获取脚本内容
    let scriptContent = '';
    if (experience.script_file) {
      // 从本地脚本文件读取（优先使用脚本文件）
      const scriptPath = path.join(SCRIPTS_DIR, experience.script_file);
      if (!fs.existsSync(scriptPath)) {
        return res.status(404).json({ error: `脚本文件不存在: ${experience.script_file}` });
      }
      scriptContent = fs.readFileSync(scriptPath, 'utf8');
      log.info(`[经验库] 使用脚本文件: ${experience.script_file}`);
    } else if (experience.script_command) {
      // 兼容旧的直接命令方式
      scriptContent = experience.script_command;
      log.info(`[经验库] 使用直接命令`);
    } else {
      return res.status(400).json({ error: '未配置脚本' });
    }

    // 参数替换：{param_name} -> actual value
    if (params && typeof params === 'object') {
      for (const [key, value] of Object.entries(params)) {
        const placeholder = `{${key}}`;
        scriptContent = scriptContent.split(placeholder).join(String(value));
      }
      log.info(`[经验库] 参数替换后命令: ${scriptContent.substring(0, 200)}`);
    }

    // 通过SSH执行脚本
    const result = await executeSSHScript(targetNode, sshUser, sshPassword, sshPort, scriptContent);

    // 保存执行结果到数据库
    if (inspection_id && log_id) {
      await pool.query(
        `UPDATE inspection_log SET
         experience_result = ?,
         experience_time = NOW()
         WHERE id = ? AND inspection_id = ?`
         + (req.productCode ? ' AND EXISTS (SELECT 1 FROM inspection_result r WHERE r.id=inspection_log.inspection_id AND r.platform_product_code=?)' : ''),
        req.productCode ? [result.output, log_id, inspection_id, req.productCode] : [result.output, log_id, inspection_id]
      );
    }

    res.json({
      success: true,
      output: result.output,
      error: result.error,
      experience_name: experience.name,
      script_description: experience.script_description
    });
  } catch (error) {
    log.error('[经验库] 执行失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 通过SSH执行脚本内容
 */
async function executeSSHScript(host, user, password, port, scriptContent) {
  return new Promise((resolve, reject) => {
    // 使用 bash -c 执行脚本，避免 stdin 冲突
    const sshArgs = [
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'ConnectTimeout=30',
      '-p', port.toString(),
      `${user}@${host}`,
      `bash -c '${scriptContent.replace(/'/g, "'\\''")}'`
    ];

    const sshProcess = spawn('sshpass', ['-p', password, 'ssh', ...sshArgs], {
      shell: false
    });

    let output = '';
    let errorOutput = '';

    sshProcess.stdout.on('data', (data) => {
      output += data.toString();
    });

    sshProcess.stderr.on('data', (data) => {
      errorOutput += data.toString();
    });

    sshProcess.on('close', (code) => {
      if (code === 0) {
        resolve({ output: output || '脚本执行成功，无输出', error: null });
      } else {
        resolve({ output: output, error: errorOutput || `脚本执行失败 (退出码: ${code})` });
      }
    });

    sshProcess.on('error', (err) => {
      if (err.code === 'ENOENT') {
        reject(new Error('sshpass未安装，请先安装: apt-get install sshpass'));
      } else {
        reject(err);
      }
    });
  });
}


module.exports = {
  init,
  router,
  matchExperience
};