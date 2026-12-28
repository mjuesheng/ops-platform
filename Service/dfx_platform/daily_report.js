const { assertEnvironments, reportUrl, tdProductScope, searchScopedDefects } = require('./report_product');
/**
 * 每日运维日报模块
 * 从数据库自动提取测试套执行和巡检数据，结合用户输入的BUG/问题信息，生成HTML日报
 * 模板参考: 6113稳定性倒计时日报格式
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('daily_report');
const config = require('../../config');
const { parseVersion } = require('../utils/version');
const { escapeHtml, severityColor } = require('../utils/format');
const { formatLocalDate } = require('../utils/date');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const hardwareDb = require('../export_service/hardware_db');

let pool = null;
let hardwareDbPool = null;

function init(dbPool) {
  pool = dbPool;
  return router;
}

function setHardwarePool(hwPool) {
  hardwareDbPool = hwPool;
}

module.exports = { init, setHardwarePool, checkAutoEmail };

// ==================== 日报模板 CRUD ====================

/**
 * 获取所有模板列表
 * GET /api/daily-report/templates
 */
router.get('/api/daily-report/templates', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, name, type, start_date, envs, td_keyword, td_version, td_creators, td_product_name,
              email_enabled, email_time, email_subject, email_to, email_cc,
              non_timer_envs, created_by, create_time, update_time
       FROM report_template WHERE (? IS NULL OR product_code = ?) ORDER BY type, name`, [req.productCode || null, req.productCode || null]
    );
    res.json({ data: rows });
  } catch (error) {
    log.error('[templates]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 获取单个模板详情
 * GET /api/daily-report/templates/:id
 */
router.get('/api/daily-report/templates/:id', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM report_template WHERE id = ? AND (? IS NULL OR product_code = ?)', [req.params.id, req.productCode || null, req.productCode || null]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: '模板不存在' });
    }
    res.json({ data: rows[0] });
  } catch (error) {
    log.error('[template-detail]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 创建模板
 * POST /api/daily-report/templates
 */
router.post('/api/daily-report/templates', async (req, res) => {
  try {
    const {
      name, type = 'timer',
      start_date, envs, td_keyword, td_version, td_creators, td_product_name,
      email_enabled = 0, email_time, email_subject, email_to, email_cc,
      non_timer_envs, html_template, created_by
    } = req.body;

    if (!name) {
      return res.status(400).json({ error: '模板名称不能为空' });
    }

    await assertEnvironments(pool, [...(envs || []), ...(non_timer_envs || [])], req.productCode);
    const [result] = await pool.query(
      `INSERT INTO report_template
        (name, type, start_date, envs, td_keyword, td_version, td_creators, td_product_name,
         email_enabled, email_time, email_subject, email_to, email_cc,
         non_timer_envs, html_template, created_by, product_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name, type,
        start_date || null,
        envs ? JSON.stringify(envs) : null,
        td_keyword || null,
        td_version || null,
        td_creators ? JSON.stringify(td_creators) : null,
        td_product_name || null,
        email_enabled ? 1 : 0,
        email_time || null,
        email_subject || null,
        email_to || null,
        email_cc || null,
        non_timer_envs ? JSON.stringify(non_timer_envs) : null,
        html_template || null,
        created_by || null, req.productCode || ''
      ]
    );

    res.json({ success: true, id: result.insertId });
  } catch (error) {
    log.error('[template-create]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 更新模板
 * PUT /api/daily-report/templates/:id
 */
router.put('/api/daily-report/templates/:id', async (req, res) => {
  try {
    const {
      name, type,
      start_date, envs, td_keyword, td_version, td_creators, td_product_name,
      email_enabled, email_time, email_subject, email_to, email_cc,
      non_timer_envs, html_template
    } = req.body;

    const fields = [];
    const values = [];

    const addField = (col, val) => {
      fields.push(`${col} = ?`);
      values.push(val);
    };

    if (name !== undefined) addField('name', name);
    if (type !== undefined) addField('type', type);
    if (start_date !== undefined) addField('start_date', start_date || null);
    if (envs !== undefined) addField('envs', envs ? JSON.stringify(envs) : null);
    if (td_keyword !== undefined) addField('td_keyword', td_keyword || null);
    if (td_version !== undefined) addField('td_version', td_version || null);
    if (td_creators !== undefined) addField('td_creators', td_creators ? JSON.stringify(td_creators) : null);
    if (td_product_name !== undefined) addField('td_product_name', td_product_name || null);
    if (email_enabled !== undefined) addField('email_enabled', email_enabled ? 1 : 0);
    if (email_time !== undefined) addField('email_time', email_time || null);
    if (email_subject !== undefined) addField('email_subject', email_subject || null);
    if (email_to !== undefined) addField('email_to', email_to || null);
    if (email_cc !== undefined) addField('email_cc', email_cc || null);
    if (non_timer_envs !== undefined) addField('non_timer_envs', non_timer_envs ? JSON.stringify(non_timer_envs) : null);
    if (html_template !== undefined) addField('html_template', html_template || null);

    if (fields.length === 0) {
      return res.status(400).json({ error: '没有要更新的字段' });
    }

    let product = req.productCode || null;
    if (!product && (envs || non_timer_envs)) {
        const [owners] = await pool.query('SELECT product_code FROM report_template WHERE id = ?', [req.params.id]);
        product = owners[0]?.product_code;
    }
    await assertEnvironments(pool, [...(envs || []), ...(non_timer_envs || [])], product);
    values.push(req.params.id, req.productCode || null, req.productCode || null);
    const [result] = await pool.query(
      `UPDATE report_template SET ${fields.join(', ')} WHERE id = ? AND (? IS NULL OR product_code = ?)`,
      values
    );
    if (req.productCode && !result.affectedRows) return res.status(404).json({ error: '模板不存在' });

    res.json({ success: true });
  } catch (error) {
    log.error('[template-update]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 删除模板
 * DELETE /api/daily-report/templates/:id
 */
router.delete('/api/daily-report/templates/:id', async (req, res) => {
  try {
    const [result] = await pool.query(
      'DELETE FROM report_template WHERE id = ? AND (? IS NULL OR product_code = ?)', [req.params.id, req.productCode || null, req.productCode || null]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: '模板不存在' });
    }
    res.json({ success: true });
  } catch (error) {
    log.error('[template-delete]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 从 TD 平台拉取缺陷数据
 * GET /api/daily-report/td-fetch?startDate=YYYY-MM-DD&productId=10290&version=&severity=&status=&creator=&keyword=&productName=
 */
router.get('/api/daily-report/td-fetch', async (req, res) => {
  try {
    const { startDate, version, severity, status, creator, keyword } = req.query;
    if (!startDate) {
      return res.status(400).json({ error: 'startDate 参数不能为空' });
    }

    // 读取 TD session 配置
    const sessionFile = path.join(__dirname, '../../config/td_session.json');
    if (!fs.existsSync(sessionFile)) {
      return res.status(400).json({ error: 'TD 未登录，请先在脚本中执行 connect 命令' });
    }

    const sessionState = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    const hasAuth = sessionState.cookie?.value || sessionState.api_token;
    if (!hasAuth) {
      return res.status(400).json({ error: 'TD 未登录，请先在脚本中执行 connect 命令' });
    }

    const scope = tdProductScope(req.productCode, sessionState);
    const scriptPath = path.join(__dirname, '../../scripts/td_query.py');

    // 严重性反向映射：前端传 P1-P4，td_query.py 需要 severity1-severity4
    const severityReverseMap = { P1: 'severity1', P2: 'severity2', P3: 'severity3', P4: 'severity4' };
    const severityArg = severity ? (severityReverseMap[severity] || severity) : '';

    // 递归拉取所有分页数据
    const allItems = scope ? await searchScopedDefects(scope, { keyword, version, severity: severityArg, status, creator, startDate }) : [];
    let page = 1;
    while (!scope) {
      const result = await new Promise((resolve, reject) => {
        const args = [
          scriptPath, 'search',
          '--start-date', startDate,
          '--page', String(page),
          '--page-size', '50',
        ];
        // 透传前端筛选参数
        if (keyword) args.push('--keyword', keyword);
        if (version) args.push('--version', version);
        if (severityArg) args.push('--severity', severityArg);
        if (status) args.push('--status', status);
        if (creator) args.push('--creator', creator);

        const proc = spawn('python3', args, { timeout: 60000 });
        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', d => { stdout += d; });
        proc.stderr.on('data', d => { stderr += d; });
        proc.on('close', code => {
          if (code !== 0) {
            reject(new Error(`td_query.py exit ${code}: ${stderr || stdout}`));
          } else {
            resolve(stdout);
          }
        });
        proc.on('error', err => reject(err));
      });

      let parsed;
      try {
        parsed = JSON.parse(result);
      } catch (e) {
        return res.status(500).json({ error: 'TD 响应解析失败: ' + result.slice(0, 200) });
      }

      if (!parsed.success) {
        return res.status(500).json({ error: parsed.error || 'TD 查询失败' });
      }

      const items = parsed.data || [];
      if (items.length === 0) break;
      allItems.push(...items);
      if (items.length < 50) break;
      page++;
    }

    // 严重性映射: severity1-4 → P1-P4
    const severityMap = { severity1: 'P1', severity2: 'P2', severity3: 'P3', severity4: 'P4' };
    const bugStats = { P1: 0, P2: 0, P3: 0, P4: 0 };

    // 创建人过滤：前端指定了 creator 时不再用 default_filters，否则用 default_filters
    const useDefaultCreators = !creator && sessionState.default_filters?.creators?.length > 0;
    const filteredItems = useDefaultCreators
      ? allItems.filter(r => sessionState.default_filters.creators.includes(r.creator))
      : allItems;

    const tdList = filteredItems.map(r => {
      const sevKey = r.severity || '';
      const sevName = severityMap[sevKey] || sevKey;
      if (bugStats[sevName] !== undefined) {
        bugStats[sevName]++;
      }
      return {
        key: r.key,
        summary: r.summary,
        severity: sevName,
        severityRaw: sevKey,
        assignerName: r.assigner,
        creatorName: r.creator || '',
        responsiblePerson: r.responsible_person || '',
        department: r.department || '',
        createTime: r.create_time,
        versionName: r.version,
      };
    });

    res.json({ success: true, tdList, bugStats, totalRaw: allItems.length });
  } catch (error) {
    log.error('[td-fetch]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 获取 TD 筛选可选值
 * GET /api/daily-report/td-filter-options
 * 返回 TD 平台中当前产品可用的版本、创建人、状态等筛选选项
 */
router.get('/api/daily-report/td-filter-options', async (req, res) => {
  try {
    const sessionFile = path.join(__dirname, '../../config/td_session.json');
    if (!fs.existsSync(sessionFile)) {
      return res.status(400).json({ error: 'TD 未登录，请先在脚本中执行 connect 命令' });
    }

    const sessionState = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
    const hasAuth = sessionState.cookie?.value || sessionState.api_token;
    if (!hasAuth) {
      return res.status(400).json({ error: 'TD 未登录，请先在脚本中执行 connect 命令' });
    }

    const scriptPath = path.join(__dirname, '../../scripts/td_query.py');

    // 拉取一页数据提取去重筛选值（不限制日期，尽量覆盖多）
    const scope = tdProductScope(req.productCode, sessionState);
    let items;
    if (scope) {
      items = await searchScopedDefects(scope, { pageSize: 200 });
    } else {
      const result = await new Promise((resolve, reject) => {
        const args = [scriptPath, 'search', '--page-size', '200'];
        const proc = spawn('python3', args, { timeout: 60000 });
        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', d => { stdout += d; });
        proc.stderr.on('data', d => { stderr += d; });
        proc.on('close', code => {
          if (code !== 0) {
            reject(new Error(`td_query.py exit ${code}: ${stderr || stdout}`));
          } else {
            resolve(stdout);
          }
        });
        proc.on('error', err => reject(err));
      });

      let parsed;
      try {
        parsed = JSON.parse(result);
      } catch (e) {
        return res.status(500).json({ error: 'TD 响应解析失败' });
      }
      if (!parsed.success) {
        return res.status(500).json({ error: parsed.error || 'TD 查询失败' });
      }

      items = parsed.data || [];
    }

    // 从数据中提取去重筛选值
    const versions = [...new Set(items.map(r => r.version).filter(Boolean))].sort();
    const creators = [...new Set(items.map(r => r.creator).filter(Boolean))].sort();
    const statuses = [...new Set(items.map(r => r.status).filter(Boolean))].sort();
    const severityMap = { severity1: 'P1', severity2: 'P2', severity3: 'P3', severity4: 'P4' };
    const severities = [...new Set(items.map(r => severityMap[r.severity] || r.severity).filter(Boolean))].sort();

    // 合并 default_filters 中的创建人列表
    const defaultCreators = scope ? [] : sessionState.default_filters?.creators || [];
    const allCreators = [...new Set([...defaultCreators, ...creators])].sort();

    res.json({
      success: true,
      options: {
        versions,
        creators: allCreators,
        statuses,
        severities,
      }
    });
  } catch (error) {
    log.error('[td-filter-options]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 获取可选择的环境列表
 * GET /api/daily-report/env-options
 */
router.get('/api/daily-report/env-options', async (req, res) => {
  try {
    // 先从 env_info 拿基本信息（含版本）
    const [rows] = await pool.query(
      `SELECT cluster_ip, collect_enabled, inspect_enabled, product_version
       FROM env_info
       WHERE cluster_ip IS NOT NULL AND cluster_ip != ''
       AND (? IS NULL OR platform_product_code = ?) ORDER BY cluster_ip`, [req.productCode || null, req.productCode || null]
    );

    // 从 hardwareDb 补充架构、类型
    const envList = rows.map(r => r.cluster_ip);
    if (envList.length > 0 && hardwareDbPool) {
      const archMap = await hardwareDb.getBatchClusterArch(envList);
      const clusterInfoMap = await hardwareDb.getBatchClusterBasicInfo(envList);
      for (const row of rows) {
        const arch = archMap.get(row.cluster_ip) || '';
        const info = clusterInfoMap.get(row.cluster_ip) || {};
        // 版本从 env_info.product_version（由定时任务从 hardware_db 同步）
        if (row.product_version) {
          const { version } = parseVersion(row.product_version);
          row.version = version;
        }
        row.arch = (arch || '').trim();
        row.cluster_type = (info.product || '').toUpperCase();
      }
    }

    res.json({ data: rows });
  } catch (error) {
    log.error('[env-options]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 获取选中环境当日的测试套和巡检数据
 * GET /api/daily-report/today-data?envs=IP1,IP2
 */
router.get('/api/daily-report/today-data', async (req, res) => {
  try {
    const { envs } = req.query;
    if (!envs) {
      return res.status(400).json({ error: 'envs 参数不能为空' });
    }

    const envList = envs.split(',').map(e => e.trim()).filter(e => e);
    if (envList.length === 0) {
      return res.status(400).json({ error: 'envs 参数格式错误' });
    }

    const product = req.productCode || null;
    await assertEnvironments(pool, envList, product);
    const placeholders = envList.map(() => '?').join(', ');
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // 查询当日测试套执行情况（按 env_ip 过滤）
    const [suiteRows] = await pool.query(
      `SELECT p.id, p.name, p.version, p.suite_type, p.tester, p.status,
              p.last_execution_time, p.success_rate, p.env_ip,
              pb.build_number, pb.start_time, pb.end_time, pb.duration
       FROM pipeline_info p
       LEFT JOIN pipeline_build pb ON p.pipeline_id = pb.pipeline_id
         AND DATE(pb.start_time) = CURDATE()
       WHERE p.env_ip IN (${placeholders}) AND (? IS NULL OR CASE LOWER(TRIM(p.product)) WHEN 'hci_sec' THEN 'hci' WHEN 'ske' THEN 'ske' WHEN 'ske_business' THEN 'ske' ELSE LOWER(TRIM(p.product)) END = ?)
       ORDER BY p.update_time DESC`,
      [...envList, product, product]
    );

    // 查询当日巡检结果
    const [inspectRows] = await pool.query(
      `SELECT id, env_ip, start_time, end_time, total_ulog, success_ulog,
              fail_ulog, timeout_ulog, total_alert, status, inspector, create_time
       FROM inspection_result
       WHERE env_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?)
         AND DATE(create_time) = CURDATE()
       ORDER BY create_time DESC`,
      [...envList, product, product]
    );

    res.json({
      suites: suiteRows,
      inspections: inspectRows
    });
  } catch (error) {
    log.error('[today-data]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

/**
 * 生成日报 HTML
 * POST /api/daily-report/generate
 * Body: {
 *   envs, startDate, bugStats, issueDesc, department, owner, diagnosis, tdNotes,
 *   problemList, templateId, type='timer',
 *   nonTimerEnvs,  // 非计时日报环境列表
 * }
 */
router.post('/api/daily-report/generate', async (req, res) => {
  try {
    const {
      envs, startDate, bugStats = {}, issueDesc = '', department = '', owner = '', diagnosis = '', tdNotes = '',
      problemList = [], p1Days = 0,
      templateId, type = 'timer', nonTimerEnvs = []
    } = req.body;

    // 从模板加载默认配置
    let template = null;
    if (templateId) {
      const [tRows] = await pool.query('SELECT * FROM report_template WHERE id = ? AND (? IS NULL OR product_code = ?)', [templateId, req.productCode || null, req.productCode || null]);
      if (req.productCode && !tRows.length) return res.status(404).json({ error: '模板不存在' });
      if (tRows.length > 0) template = tRows[0];
    }

    // 非计时日报走独立逻辑
    if (type === 'non_timer') {
      return await generateNonTimerReport(req, res, { template, nonTimerEnvs });
    }

    // === 计时日报（原逻辑，增加模板默认值填充） ===
    const effectiveEnvs = (envs && envs.length > 0) ? envs : (template?.envs ? (typeof template.envs === 'string' ? JSON.parse(template.envs) : template.envs) : []);
    // start_date 是 DATE 列，池子建在 timezone '+08:00' 且未开 dateStrings，
    // 取回来是「+08:00 零点」的 Date；用 toISOString() 拿的是 UTC 日期，会早一天
    // （实测：库内 2026-11-01 → 2026-10-31T16:00:00Z → 取到 2026-10-31）。
    // 必须按本地日期格式化，否则报表头部日期与「计时天数」各差一天。
    const effectiveStartDate = startDate
      || (template?.start_date ? formatLocalDate(new Date(template.start_date)) : null);

    if (!effectiveEnvs || effectiveEnvs.length === 0) {
      return res.status(400).json({ error: '请选择至少一个计时环境' });
    }
    if (!effectiveStartDate) {
      return res.status(400).json({ error: '请选择计时开始日期' });
    }

    // 规范化 problemList 字段名
    const normalizedList = (problemList || []).map(p => ({
      time: p.time || '-',
      severity: p.severity || '-',
      phenomenon: p.phenomenon || p.issueDesc || p.summary || '-',
      reporter: p.reporter || '-',
      devDept: p.devDept || p.department || '-',
      devOwner: p.devOwner || p.owner || '-',
      diagnosis: p.diagnosis || '',
      tdKey: p.tdKey || p.tdNotes || '',
      isTicket: p.isTicket !== undefined ? p.isTicket : true,
      isBlocking: p.isBlocking || false,
      notes: p.notes || '-',
    }));

    const _issueDesc = issueDesc;
    const _department = department;
    const _owner = owner;
    const _diagnosis = diagnosis;
    const _tdNotes = tdNotes;

    const envList = Array.isArray(effectiveEnvs) ? effectiveEnvs : [effectiveEnvs];
    const product = req.productCode || template?.product_code || null;
    await assertEnvironments(pool, envList, product);
    const placeholders = envList.map(() => '?').join(', ');

    // 计算连续P1天数和计时天数
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const start = new Date(effectiveStartDate);
    start.setHours(0, 0, 0, 0);
    const daysDiff = Math.max(0, Math.floor((today - start) / (1000 * 60 * 60 * 24)) + 1);

    // 查询环境信息（版本、架构、主机数量）
    const envInfoMap = {};
    if (hardwareDbPool) {
      try {
        // 主机数量 + product 从 cluster（统一封装）
        const clusterInfoMap = await hardwareDb.getBatchClusterBasicInfo(envList);
        for (const [ip, info] of clusterInfoMap) {
          envInfoMap[ip] = { node_count: info.node_count || 0, product: (info.product || '').toUpperCase() };
        }

        // 版本从 env_info.product_version（由定时任务从 hardware_db 同步）
        const [envRows] = await pool.query(
          `SELECT cluster_ip, product_version FROM env_info WHERE cluster_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?)`,
          [...envList, product, product]
        );
        for (const row of envRows) {
          if (!envInfoMap[row.cluster_ip]) {
            envInfoMap[row.cluster_ip] = {};
          }
          if (row.product_version) {
            const { version } = parseVersion(row.product_version);
            envInfoMap[row.cluster_ip].version = version;
            envInfoMap[row.cluster_ip].product_version_full = row.product_version.trim();
          }
        }

        // 架构（统一封装）
        const archMap = await hardwareDb.getBatchClusterArch(envList);
        for (const [ip, arch] of archMap) {
          if (envInfoMap[ip] && arch) {
            envInfoMap[ip].cpu_type = arch;
          }
        }
      } catch (e) {
        log.warn('[generate] 硬件库环境信息查询失败:', e.message);
      }
    }

    // 回填默认值
    for (const ip of envList) {
      if (!envInfoMap[ip]) {
        envInfoMap[ip] = {};
      }
      envInfoMap[ip].version = envInfoMap[ip].version || '-';
      envInfoMap[ip].cpu_type = envInfoMap[ip].cpu_type || '-';
      envInfoMap[ip].node_count = envInfoMap[ip].node_count || 0;
      envInfoMap[ip].product_version_full = envInfoMap[ip].product_version_full || '-';
      envInfoMap[ip].product = envInfoMap[ip].product || '';
    }

    // 校验所有环境版本一致，取版本号和产品名作为标题
    const versions = [...new Set(envList.map(ip => envInfoMap[ip]?.version).filter(v => v && v !== '-'))];
    const products = [...new Set(envList.map(ip => envInfoMap[ip]?.product).filter(Boolean))];
    if (versions.length > 1) {
      return res.status(400).json({ error: `所选环境版本不一致（${versions.join('、')}），请选择版本一致的环境` });
    }
    const titleVersion = versions[0] || '6.11.3';
    const titleProduct = products[0] || '';

    // 查询测试套执行情况（从 case_result 查，按 env_info 过滤）
    // execute_time 可能为空（历史数据），不做日期过滤
    const [suiteRows] = await pool.query(
      `SELECT cr.pipeline_id, cr.case_name, cr.real_case_name, cr.status,
              cr.start_time, cr.end_time, cr.execute_time, cr.env_info,
              p.name as pipeline_name, p.version, p.cpu_type
       FROM case_result cr
       JOIN pipeline_info p ON cr.pipeline_id = p.pipeline_id
       WHERE cr.env_info IN (${placeholders}) AND (? IS NULL OR CASE LOWER(TRIM(p.product)) WHEN 'hci_sec' THEN 'hci' WHEN 'ske' THEN 'ske' WHEN 'ske_business' THEN 'ske' ELSE LOWER(TRIM(p.product)) END = ?)
       ORDER BY cr.env_info, p.name, cr.execute_time DESC`,
      [...envList, product, product]
    );

    // 按环境分组测试套（按流水线名去重，每行一个测试套）
    const suitesByEnv = {};
    for (const env of envList) {
      suitesByEnv[env] = [];
    }
    // 按 pipeline_name 去重
    const seen = new Set();
    for (const s of suiteRows) {
      const key = `${s.env_info}||${s.pipeline_name}`;
      if (!seen.has(key) && suitesByEnv[s.env_info]) {
        seen.add(key);
        suitesByEnv[s.env_info].push(s);
      }
    }

    // 查询当日巡检结果
    const [inspectRows] = await pool.query(
      `SELECT id, env_ip, start_time, end_time, total_ulog, success_ulog,
              fail_ulog, timeout_ulog, total_alert, status, inspector, create_time
       FROM inspection_result
       WHERE env_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?)
         AND DATE(create_time) = CURDATE()
       ORDER BY env_ip, create_time DESC`,
      [...envList, product, product]
    );

    
    // 按环境分组巡检
    const inspectionsByEnv = {};
    for (const env of envList) {
      inspectionsByEnv[env] = [];
    }
    for (const i of inspectRows) {
      if (inspectionsByEnv[i.env_ip]) {
        inspectionsByEnv[i.env_ip].push(i);
      }
    }

    let html;
    if (template?.html_template) {
      // 使用模板的 HTML 模板渲染
      const defaultHtml = buildReportHtml({
        envList, startDate: effectiveStartDate, daysDiff,
        p1Days: p1Days || daysDiff, titleProduct, titleVersion, bugStats,
        issueDesc: _issueDesc, department: _department, owner: _owner,
        diagnosis: _diagnosis, tdNotes: _tdNotes,
        reportNotes: req.body.reportNotes || '',
        suitesByEnv, inspections: inspectRows, inspectionsByEnv,
        envInfoMap, problemList: normalizedList,
        generatedAt: new Date().toLocaleString('zh-CN')
      });
      // 构建{{变量}}替换映射
      const varMap = {
        titleProduct, titleVersion,
        daysDiff: String(daysDiff),
        startDate: effectiveStartDate,
        date: new Date().toISOString().split('T')[0],
        envList: envList.join(', '),
      };
      html = template.html_template;
      for (const [k, v] of Object.entries(varMap)) {
        html = html.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), v);
      }
      // 如果模板不含完整HTML结构，则嵌入默认生成内容
      if (!html.includes('<html') && !html.includes('<!DOCTYPE')) {
        html = defaultHtml;
      }
    } else {
      html = buildReportHtml({
        envList, startDate: effectiveStartDate, daysDiff,
        p1Days: p1Days || daysDiff, titleProduct, titleVersion, bugStats,
        issueDesc: _issueDesc, department: _department, owner: _owner,
        diagnosis: _diagnosis, tdNotes: _tdNotes,
        reportNotes: req.body.reportNotes || '',
        suitesByEnv, inspections: inspectRows, inspectionsByEnv,
        envInfoMap, problemList: normalizedList,
        generatedAt: new Date().toLocaleString('zh-CN')
      });
    }

    res.json({ success: true, html, titleProduct, titleVersion, daysDiff });
  } catch (error) {
    log.error('[generate]', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

function buildReportHtml({ envList, startDate, daysDiff, p1Days, titleProduct, titleVersion, bugStats, issueDesc, department, owner, diagnosis, tdNotes, reportNotes, suitesByEnv, inspections, inspectionsByEnv, envInfoMap, problemList, generatedAt }) {
  const todayStr = new Date().toLocaleDateString('zh-CN');

  // 环境信息表（版本/架构/集群IP/主机数量/版本信息/计时天数）
  const envInfoRows2 = envList.map(ip => {
    const info = envInfoMap[ip] || {};
    return `<tr>
      <td>${escapeHtml(info.version || '-')}</td>
      <td>${escapeHtml(info.cpu_type || '-')}</td>
      <td>${escapeHtml(ip)}</td>
      <td>${info.node_count || '-'}</td>
      <td><span style="font-size:11px">${escapeHtml(info.product_version_full || '-')}</span></td>
      <td>${daysDiff}天</td>
    </tr>`;
  }).join('');

  // 测试套按环境分组（每个环境一行，所有流水线名合并显示）
  const suiteContent = envList.map(ip => {
    const envSuites = suitesByEnv[ip] || [];
    if (envSuites.length === 0) {
      return `<tr>
        <td>${escapeHtml(ip)}</td>
        <td>${escapeHtml(envInfoMap[ip]?.cpu_type || '-')}</td>
        <td>${envInfoMap[ip]?.node_count || '-'}</td>
        <td><div class="editable" contenteditable="true"></div></td>
        <td><div class="editable" contenteditable="true"></div></td>
      </tr>`;
    }
    // 合并所有流水线名
    const names = envSuites.map(s => escapeHtml(s.pipeline_name || '-')).join('<br>');
    return `<tr>
      <td>${escapeHtml(ip)}</td>
      <td>${escapeHtml(envInfoMap[ip]?.cpu_type || '-')}</td>
      <td>${envInfoMap[ip]?.node_count || '-'}</td>
      <td>${names}</td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
    </tr>`;
  }).join('');

  // 巡检按环境分组渲染（内容固定，成功状态）
  const inspectContent = envList.map(ip => {
    const envInspections = inspectionsByEnv[ip] || [];
    // 分级显示巡检内容
    const inspectItems = [
      '环境检查测试套',
      '页面检查',
      '  告警',
      '  操作日志',
      '  主机界面',
      '  存储界面',
    ].join('<br>');
    if (envInspections.length === 0) {
      // 无记录时显示固定内容
      return `<tr>
        <td>${escapeHtml(ip)}</td>
        <td>${escapeHtml(envInfoMap[ip]?.cpu_type || '-')}</td>
        <td>${envInfoMap[ip]?.node_count || '-'}</td>
        <td>${inspectItems}</td>
        <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      </tr>`;
    }
    return envInspections.map(i => {
      return `<tr>
        <td>${escapeHtml(ip)}</td>
        <td>${escapeHtml(envInfoMap[ip]?.cpu_type || '-')}</td>
        <td>${envInfoMap[ip]?.node_count || '-'}</td>
        <td>${inspectItems}</td>
        <td><div class="editable" contenteditable="true" style="min-height:20px">${i.total_ulog || 0}总 / ${i.success_ulog || 0}成功 / ${i.fail_ulog || 0}失败 / ${i.timeout_ulog || 0}超时</div></td>
      </tr>`;
    }).join('');
  }).join('');

  // BUG统计
  const bugP1 = bugStats.P1 || 0;
  const bugP2 = bugStats.P2 || 0;
  const bugP3 = bugStats.P3 || 0;
  const bugP4 = bugStats.P4 || 0;
  const bugTotal = bugP1 + bugP2 + bugP3 + bugP4;
  const pct = (n) => bugTotal > 0 ? ((n / bugTotal) * 100).toFixed(1) + '%' : '0%';

  // 问题汇总
  let problemRows = '';
  if (problemList.length === 0) {
    problemRows = `<tr>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
      <td><div class="editable" contenteditable="true" style="min-height:20px"></div></td>
    </tr>`;
  } else {
    problemRows = problemList.map(p => `<tr>
      <td><div class="editable" contenteditable="true">${escapeHtml(p.time || '-')}</div></td>
      <td><span style="color:${severityColor(p.severity)}"><div class="editable" contenteditable="true">${escapeHtml(p.severity || '-')}</div></span></td>
      <td><div class="editable" contenteditable="true">${escapeHtml(p.phenomenon || '-')}</div></td>
      <td><div class="editable" contenteditable="true">${escapeHtml(p.reporter || '-')}</div></td>
      <td><div class="editable" contenteditable="true">${escapeHtml(p.devDept || '-')}</div></td>
      <td><div class="editable" contenteditable="true">${escapeHtml(p.devOwner || '-')}</div></td>
      <td><div class="editable" contenteditable="true">${p.isTicket ? '是' : '-'}</div></td>
      <td><div class="editable" contenteditable="true">${p.isBlocking ? '是' : '否'}</div></td>
      <td><div class="editable" contenteditable="true">${escapeHtml(p.notes || '-')}</div></td>
    </tr>`).join('');
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(titleProduct)}${escapeHtml(titleVersion)}稳定性倒计时</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, "Microsoft YaHei", Arial, sans-serif; font-size: 13px; color: #333; background: #fff; padding: 20px; }
  .report-container { max-width: 1200px; margin: 0 auto; }

  .p1-banner { text-align: left; font-size: 20px; color: #1e3a5f; padding: 14px 0 6px; font-weight: 600; border-bottom: 1px solid #e2e8f0; margin-bottom: 6px; }
  .p1-banner strong { color: #ef4444; }

  .report-header { background: linear-gradient(135deg, #1e3a5f 0%, #2d5a87 100%); color: white; padding: 28px 30px; border-radius: 8px 8px 0 0; }
  .report-header h1 { font-size: 24px; font-weight: 700; margin-bottom: 8px; }
  .report-header .p1-note { font-size: 16px; color: #fbbf24; margin-bottom: 6px; }
  .report-header .meta { font-size: 13px; opacity: 0.85; line-height: 1.6; }

  .report-body { background: white; padding: 24px 30px; border-radius: 0 0 8px 8px; border: 1px solid #e2e8f0; }

  .section { margin-bottom: 28px; }
  .section-title { font-size: 15px; font-weight: 700; color: #1e3a5f; padding: 8px 0; border-bottom: 2px solid #2d5a87; margin-bottom: 12px; display: flex; align-items: center; gap: 8px; }
  .subsection-title { font-size: 13px; font-weight: 600; color: #334155; padding: 6px 0; border-bottom: 1px solid #cbd5e1; margin-bottom: 10px; margin-top: 16px; }

  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th { background: #f1f5f9; color: #475569; font-weight: 600; text-align: left; padding: 8px 10px; border: 1px solid #e2e8f0; white-space: nowrap; }
  td { padding: 7px 10px; border: 1px solid #e2e8f0; vertical-align: top; line-height: 1.5; }
  tr:hover td { background: #f8fafc; }

  .bug-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 8px; }
  .bug-item { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px; text-align: center; }
  .bug-item .bug-label { font-size: 12px; color: #64748b; }
  .bug-item .bug-value { font-size: 22px; font-weight: 700; }
  .bug-item .bug-pct { font-size: 11px; color: #94a3b8; }
  .bug-item.p1 { border-color: #ef4444; }
  .bug-item.p1 .bug-value { color: #ef4444; }
  .bug-item.p2 { border-color: #f97316; }
  .bug-item.p2 .bug-value { color: #f97316; }
  .bug-item.p3 { border-color: #eab308; }
  .bug-item.p3 .bug-value { color: #eab308; }
  .bug-item.p4 { border-color: #22c55e; }
  .bug-item.p4 .bug-value { color: #22c55e; }

  .report-footer { text-align: center; color: #94a3b8; font-size: 12px; padding: 14px; border-top: 1px solid #e2e8f0; margin-top: 20px; }

  .editable { outline: none; }
  .editable:focus { background: #f0f9ff; border-radius: 4px; }

  @media print {
    body { background: white; padding: 0; }
    .report-header { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .bug-item, .kpi-card { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
<div class="report-container">
  <!-- 头部 -->
  <div class="report-header">
    <h1>${escapeHtml(titleProduct)}${escapeHtml(titleVersion)}稳定性倒计时</h1>
    <div class="meta">
      <div>计时开始日期：${startDate}</div>
      <div>报告生成时间：${generatedAt}</div>
    </div>
  </div>

  <div class="report-body">
    <!-- P1天数大标题 -->
    <div class="p1-banner">连续未出现P1类问题天数：<strong>${p1Days}</strong> 天</div>

    <!-- 一、版本稳定性环境 -->
    <div class="section">
      <div class="section-title">一、版本稳定性环境</div>

      <!-- 环境信息表 -->
      <div class="subsection-title">版本信息</div>
      <table>
        <thead>
          <tr>
            <th>版本</th>
            <th>架构</th>
            <th>集群IP</th>
            <th>主机数量</th>
            <th>版本信息</th>
            <th>计时天数</th>
          </tr>
        </thead>
        <tbody>${envInfoRows2}</tbody>
      </table>

      <!-- 1. 新增问题跟踪 -->
      <div class="subsection-title">1. 新增问题跟踪</div>
      <table>
        <thead>
          <tr>
            <th>问题描述</th>
            <th>部门</th>
            <th>问题责任人</th>
            <th>定位情况</th>
            <th>TD</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td><div class="editable" contenteditable="true" style="min-height:20px">${escapeHtml(issueDesc)}</div></td>
            <td><div class="editable" contenteditable="true" style="min-height:20px">${escapeHtml(department)}</div></td>
            <td><div class="editable" contenteditable="true" style="min-height:20px">${escapeHtml(owner)}</div></td>
            <td><div class="editable" contenteditable="true" style="min-height:20px">${escapeHtml(diagnosis)}</div></td>
            <td><div class="editable" contenteditable="true" style="min-height:20px">${escapeHtml(tdNotes)}</div></td>
            <td><div class="editable" contenteditable="true" style="min-height:20px">${escapeHtml(reportNotes || '-')}</div></td>
          </tr>
        </tbody>
      </table>

      <!-- 2. 稳定性BUG信息统计 -->
      <div class="subsection-title">2. 稳定性BUG信息统计</div>
      <table style="margin-bottom: 8px;">
        <thead>
          <tr>
            <th colspan="2">严重性</th>
            <th colspan="2">P1（紧急）</th>
            <th colspan="2">P2（高）</th>
            <th colspan="2">P3（中）</th>
            <th colspan="2">P4（低）</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td colspan="2"><strong>数量</strong></td>
            <td colspan="2" style="color:#ef4444;font-weight:700"><div class="editable" contenteditable="true">${bugP1}</div></td>
            <td colspan="2" style="color:#f97316;font-weight:700"><div class="editable" contenteditable="true">${bugP2}</div></td>
            <td colspan="2" style="color:#eab308;font-weight:700"><div class="editable" contenteditable="true">${bugP3}</div></td>
            <td colspan="2" style="color:#22c55e;font-weight:700"><div class="editable" contenteditable="true">${bugP4}</div></td>
          </tr>
          <tr>
            <td colspan="2"><strong>百分比</strong></td>
            <td colspan="2">${pct(bugP1)}</td>
            <td colspan="2">${pct(bugP2)}</td>
            <td colspan="2">${pct(bugP3)}</td>
            <td colspan="2">${pct(bugP4)}</td>
          </tr>
        </tbody>
      </table>

      <!-- 3. 问题汇总 -->
      <div class="subsection-title">3. 问题汇总</div>
      <table>
        <thead>
          <tr>
            <th>发现时间</th>
            <th>严重性</th>
            <th>问题现象</th>
            <th>提出人</th>
            <th>责任部门</th>
            <th>开发跟踪人</th>
            <th>是否提单</th>
            <th>是否阻塞测试</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody>${problemRows}</tbody>
      </table>
    </div>

    <!-- 二、版本稳定性具体执行内容 -->
    <div class="section">
      <div class="section-title">二、版本稳定性具体执行内容</div>

      <!-- 1. 用例执行内容 -->
      <div class="subsection-title">1. 用例执行内容</div>
      <table>
        <thead>
          <tr>
            <th>环境</th>
            <th>架构</th>
            <th>节点</th>
            <th>业务执行内容</th>
            <th>备注</th>
          </tr>
        </thead>
        <tbody>${suiteContent}</tbody>
      </table>

      <!-- 2. 巡检内容 -->
      <div class="subsection-title">2. 巡检内容</div>
      <table>
        <thead>
          <tr>
            <th>环境</th>
            <th>架构</th>
            <th>节点</th>
            <th>巡检内容</th>
            <th>备注</th>
        </thead>
        <tbody>${inspectContent}</tbody>
      </table>
    </div>

    <div class="report-footer">
      由 DFX 运维平台自动生成 · ${generatedAt}
    </div>
  </div>
</div>
<script>
(function() {
  var isEditing = false;
  document.body.contentEditable = 'false';
  document.querySelectorAll('.editable').forEach(function(el) {
    el.contentEditable = 'false';
  });
  window.toggleEdit = function(editing) {
    isEditing = (editing !== undefined) ? !!editing : !isEditing;
    document.body.contentEditable = isEditing ? 'true' : 'false';
    document.body.classList.toggle('editing', isEditing);
    document.querySelectorAll('.editable').forEach(function(el) {
      el.contentEditable = isEditing ? 'true' : 'false';
    });
  };
  // Expose getHtml for parent to retrieve edited content
  window.getReportHtml = function() {
    return document.documentElement.outerHTML;
  };
})();
</script>
</body>
</html>`;
}


// ==================== HTML 构建 ====================

/**
 * HTML 截图接口
 * POST /api/daily-report/screenshot
 * 接收 HTML 内容，用 Playwright 渲染后截图为 PNG
 */
router.post('/api/daily-report/screenshot', async (req, res) => {
  let browser = null;
  try {
    const { html, title } = req.body;
    if (!html) {
      return res.status(400).json({ error: 'html 参数不能为空' });
    }

    const { chromium } = require('playwright');
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.setContent(html, { waitUntil: 'networkidle' });

    const screenshotBuffer = await page.screenshot({ fullPage: true, type: 'png' });

    // 保存截图到报告目录
    const reportDir = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';
    if (!fs.existsSync(reportDir)) {
      fs.mkdirSync(reportDir, { recursive: true });
    }
    const reportId = `${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
    const filename = `${reportId}.png`;
    const filePath = path.join(reportDir, filename);
    fs.writeFileSync(filePath, screenshotBuffer);

    // 写入 report_info 表
    const reportTitle = title || '报表截图';
    const fileSize = screenshotBuffer.length;
    try {
      await pool.query(
        `INSERT INTO report_info (report_id, filename, name, source, file_size, content_type, product_code)
         VALUES (?, ?, ?, 'screenshot', ?, 'image/png', ?)`,
        [reportId, filename, reportTitle, fileSize, req.productCode || '']
      );
    } catch (dbErr) {
      if (req.productCode) { fs.unlinkSync(filePath); throw dbErr; }
      log.warn('[screenshot] 写入 report_info 失败:', dbErr.message);
    }

    log.info(`[screenshot] 截图已保存: ${filename} (${(fileSize / 1024).toFixed(1)}KB)`);
    res.json({ success: true, reportId, filename, url: reportUrl(`/reports/${filename}`, req.productCode) });
  } catch (error) {
    log.error('[screenshot]', error);
    res.status(error.status || 500).json({ error: error.message });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
});

// ==================== 非计时日报生成 ====================

const COP_BASE_URL = 'http://cop.sangfor.com';

async function generateNonTimerReport(req, res, { template, nonTimerEnvs }) {
  const envList = (nonTimerEnvs && nonTimerEnvs.length > 0)
    ? nonTimerEnvs
    : (template?.non_timer_envs ? (typeof template.non_timer_envs === 'string' ? JSON.parse(template.non_timer_envs) : template.non_timer_envs) : []);

  if (envList.length === 0) {
    return res.status(400).json({ error: '非计时日报请至少选择一个环境' });
  }

  const product = req.productCode || template?.product_code || null;
  await assertEnvironments(pool, envList, product);
  const placeholders = envList.map(() => '?').join(', ');
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toISOString().split('T')[0];
  const todayStr = new Date().toISOString().split('T')[0];

  // 1. 流水线进展：按环境查启用的流水线 + 昨日构建记录
  const [pipelineRows] = await pool.query(
    `SELECT p.id, p.name, p.version, p.env_ip, p.status,
            pb.build_number, pb.start_time, pb.end_time, pb.duration, pb.status as build_status
     FROM pipeline_info p
     LEFT JOIN pipeline_build pb ON p.pipeline_id = pb.pipeline_id
       AND DATE(pb.start_time) = DATE(DATE_SUB(CURDATE(), INTERVAL 1 DAY))
     WHERE p.env_ip IN (${placeholders}) AND (? IS NULL OR CASE LOWER(TRIM(p.product)) WHEN 'hci_sec' THEN 'hci' WHEN 'ske' THEN 'ske' WHEN 'ske_business' THEN 'ske' ELSE LOWER(TRIM(p.product)) END = ?)
       AND p.status IN ('running', 'active', 'enabled')
     ORDER BY p.env_ip, p.name`,
    [...envList, product, product]
  );

  // 按环境分组
  const pipelinesByEnv = {};
  for (const ip of envList) pipelinesByEnv[ip] = [];
  for (const p of pipelineRows) {
    if (pipelinesByEnv[p.env_ip]) pipelinesByEnv[p.env_ip].push(p);
  }

  // 2. 环境运维进展
  const [envRows] = await pool.query(
    `SELECT cluster_ip, product_version, monitor_enabled, monitor_nodes,
            monitor_processes, alerts, last_metric_time
     FROM env_info WHERE cluster_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?)`,
    [...envList, product, product]
  );
  const envInfoMap = {};
  for (const row of envRows) {
    const { version } = parseVersion(row.product_version);
    let alertData = null;
    if (row.alerts) {
      try { alertData = typeof row.alerts === 'string' ? JSON.parse(row.alerts) : row.alerts; } catch {}
    }
    let monitorNodes = null;
    if (row.monitor_nodes) {
      try { monitorNodes = typeof row.monitor_nodes === 'string' ? JSON.parse(row.monitor_nodes) : row.monitor_nodes; } catch {}
    }
    envInfoMap[row.cluster_ip] = {
      version, product_version: row.product_version || '-',
      monitor_enabled: row.monitor_enabled || 0,
      monitor_nodes: monitorNodes, monitor_processes: row.monitor_processes || '',
      alerts: alertData, last_metric_time: row.last_metric_time
    };
  }

  // 3. 昨日巡检结果
  const [inspectRows] = await pool.query(
    `SELECT id, env_ip, start_time, end_time, total_ulog, success_ulog,
            fail_ulog, timeout_ulog, total_alert, status
     FROM inspection_result
     WHERE env_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?)
       AND DATE(create_time) = DATE(DATE_SUB(CURDATE(), INTERVAL 1 DAY))
     ORDER BY env_ip, create_time DESC`,
    [...envList, product, product]
  );

  // 4. 环境状态列表（仅指定环境）—— 收编到 hardware_db 封装层
  const clusterInfoMap = await hardwareDb.getBatchClusterBasicInfo(envList);
  const clusterMap = {};
  for (const [ip, info] of clusterInfoMap) {
    clusterMap[ip] = { cluster_ip: ip, product: info.product, node_count: info.node_count };
  }

  // 构建 HTML
  const html = buildNonTimerReportHtml({
    envList, yesterdayStr, todayStr,
    pipelinesByEnv, envInfoMap, inspectRows, clusterMap,
    generatedAt: new Date().toLocaleString('zh-CN')
  });

  // 如果有模板的 html_template 则替换变量
  let finalHtml = html;
  if (template?.html_template) {
    const varMap = {
      date: todayStr,
      yesterday: yesterdayStr,
      envList: envList.join(', '),
    };
    finalHtml = template.html_template;
    for (const [k, v] of Object.entries(varMap)) {
      finalHtml = finalHtml.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), v);
    }
    if (!finalHtml.includes('<html') && !finalHtml.includes('<!DOCTYPE')) {
      finalHtml = html;
    }
  }

  res.json({ success: true, html: finalHtml, type: 'non_timer' });
}

function buildNonTimerReportHtml({ envList, yesterdayStr, todayStr, pipelinesByEnv, envInfoMap, inspectRows, clusterMap, generatedAt }) {
  // 流水线进展表格
  const pipelineContent = envList.map(ip => {
    const envPipelines = pipelinesByEnv[ip] || [];
    const envLink = `${COP_BASE_URL}/env-detail?ip=${encodeURIComponent(ip)}`;
    if (envPipelines.length === 0) {
      return `<tr>
        <td><a href="${envLink}" target="_blank">${escapeHtml(ip)}</a></td>
        <td>-</td><td>-</td><td>-</td><td>无执行记录</td>
      </tr>`;
    }
    return envPipelines.map(p => `<tr>
      <td><a href="${envLink}" target="_blank">${escapeHtml(ip)}</a></td>
      <td>${escapeHtml(p.name || '-')}</td>
      <td>${p.build_number || '-'}</td>
      <td>${p.start_time ? new Date(p.start_time).toLocaleString('zh-CN') : '-'}</td>
      <td>${p.build_status || (p.end_time ? '完成' : '运行中')}</td>
    </tr>`).join('');
  }).join('');

  // 环境运维进展表格
  const opsContent = envList.map(ip => {
    const info = envInfoMap[ip] || {};
    const envLink = `${COP_BASE_URL}/env-detail?ip=${encodeURIComponent(ip)}`;
    const cluster = clusterMap[ip] || {};
    const product = (cluster.product || '').toUpperCase() || '-';

    // 监控状态
    const monitorStatus = info.monitor_enabled ? '已启用' : '未启用';
    const monitorDetail = info.monitor_enabled && info.monitor_nodes
      ? Object.values(info.monitor_nodes).filter(n => n.nodeExporter === 'ok').length + '/' + Object.keys(info.monitor_nodes).length + ' 节点正常'
      : '-';

    // 告警
    const alerts = info.alerts;
    const offlineNodes = alerts?.offlineNodes?.length || 0;
    const storageAlerts = alerts?.storageAlerts?.length || 0;
    const alertSummary = (offlineNodes + storageAlerts) > 0
      ? `<span style="color:var(--r)">${offlineNodes}离线 ${storageAlerts}存储</span>`
      : '<span style="color:var(--g)">正常</span>';

    // 昨日巡检
    const yesterdayInspects = inspectRows.filter(i => i.env_ip === ip);
    const inspectSummary = yesterdayInspects.length > 0
      ? yesterdayInspects.map(i => `${i.success_ulog || 0}成功/${i.fail_ulog || 0}失败`).join('<br>')
      : '无巡检';

    return `<tr>
      <td><a href="${envLink}" target="_blank">${escapeHtml(ip)}</a></td>
      <td>${escapeHtml(info.version || '-')}</td>
      <td>${product}</td>
      <td>${monitorStatus} (${monitorDetail})</td>
      <td>${alertSummary}</td>
      <td>${inspectSummary}</td>
    </tr>`;
  }).join('');

  // 环境状态总览表格
  const statusContent = envList.map(ip => {
    const info = envInfoMap[ip] || {};
    const cluster = clusterMap[ip] || {};
    const envLink = `${COP_BASE_URL}/env-detail?ip=${encodeURIComponent(ip)}`;
    return `<tr>
      <td><a href="${envLink}" target="_blank">${escapeHtml(ip)}</a></td>
      <td>${escapeHtml(info.version || '-')}</td>
      <td>${(cluster.product || '').toUpperCase() || '-'}</td>
      <td>${info.monitor_enabled ? '已启用' : '未启用'}</td>
      <td>${escapeHtml(info.monitor_processes || '-')}</td>
      <td>${info.last_metric_time ? new Date(info.last_metric_time).toLocaleString('zh-CN') : '-'}</td>
    </tr>`;
  }).join('');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>运维进展日报 ${todayStr}</title>
<style>
  body { font-family: "Microsoft YaHei", sans-serif; margin: 20px; background: #f8fafc; }
  h1 { text-align: center; color: #1e293b; font-size: 22px; }
  h2 { color: #334155; font-size: 16px; border-bottom: 2px solid #e2e8f0; padding-bottom: 6px; margin-top: 24px; }
  .meta { text-align: center; color: #64748b; font-size: 13px; margin-bottom: 20px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 20px; font-size: 13px; }
  th { background: #f1f5f9; color: #334155; padding: 8px 12px; text-align: left; border: 1px solid #e2e8f0; }
  td { padding: 6px 12px; border: 1px solid #e2e8f0; vertical-align: top; }
  tr:hover td { background: #f8fafc; }
  a { color: #2563eb; text-decoration: none; }
  a:hover { text-decoration: underline; }
  .footer { text-align: center; color: #94a3b8; font-size: 11px; margin-top: 30px; }
</style>
</head>
<body>
<h1>运维进展日报</h1>
<div class="meta">统计日期：${yesterdayStr} | 生成时间：${generatedAt}</div>

<h2>一、流水线进展</h2>
<table>
  <thead><tr><th>环境IP</th><th>流水线</th><th>构建号</th><th>开始时间</th><th>结果</th></tr></thead>
  <tbody>${pipelineContent}</tbody>
</table>

<h2>二、环境运维进展</h2>
<table>
  <thead><tr><th>环境IP</th><th>版本</th><th>产品</th><th>监控状态</th><th>告警</th><th>昨日巡检</th></tr></thead>
  <tbody>${opsContent}</tbody>
</table>

<h2>三、环境状态列表</h2>
<table>
  <thead><tr><th>环境IP</th><th>版本</th><th>产品</th><th>监控</th><th>监控进程</th><th>最近指标时间</th></tr></thead>
  <tbody>${statusContent}</tbody>
</table>

<div class="footer">由 dfx-ops-console 自动生成</div>
</body>
</html>`;
}

// ==================== 自动邮件定时任务 ====================

async function checkAutoEmail() {
  try {
    const now = new Date();
    const currentTime = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const todayDate = now.toISOString().split('T')[0];

    const [templates] = await pool.query(
      'SELECT * FROM report_template WHERE email_enabled = 1 AND email_time = ? AND (last_email_sent IS NULL OR last_email_sent != ?)',
      [currentTime, todayDate]
    );

    for (const tpl of templates) {
      try {
        log.info(`[自动邮件] 模板"${tpl.name}"触发自动发送 (${currentTime})`);

        const tplType = tpl.type || 'timer';
        const envList = tplType === 'non_timer'
          ? (tpl.non_timer_envs ? (typeof tpl.non_timer_envs === 'string' ? JSON.parse(tpl.non_timer_envs) : tpl.non_timer_envs) : [])
          : (tpl.envs ? (typeof tpl.envs === 'string' ? JSON.parse(tpl.envs) : tpl.envs) : []);

        if (envList.length === 0) {
          log.warn(`[自动邮件] 模板"${tpl.name}"无环境配置，跳过`);
          continue;
        }

        // 生成日报
        let html;
        if (tplType === 'non_timer') {
          // 复用 generateNonTimerReport 的数据查询逻辑
          const result = await generateNonTimerReportData(envList, tpl);
          html = result.html;
        } else {
          // 同 :531 的时区问题：DATE 列要按本地日期取，不能走 toISOString（会早一天）
          const startDate = tpl.start_date ? formatLocalDate(new Date(tpl.start_date)) : null;
          if (!startDate) {
            log.warn(`[自动邮件] 计时模板"${tpl.name}"无开始日期，跳过`);
            continue;
          }
          // 内部调用 generate 接口逻辑
          const result = await generateTimerReportData(envList, startDate, tpl);
          html = result.html;
        }

        if (!html) {
          log.warn(`[自动邮件] 模板"${tpl.name}"生成日报为空，跳过`);
          continue;
        }

        // 替换邮件标题变量
        let subject = tpl.email_subject || '运维日报';
        const varMap = { date: todayDate };
        for (const [k, v] of Object.entries(varMap)) {
          subject = subject.replace(new RegExp(`\\{${k}\\}`, 'g'), v);
        }

        // 发送邮件
        const mailResult = await new Promise((resolve, reject) => {
          const bodyFile = path.join(require('os').tmpdir(), `auto_mail_${Date.now()}.tmp`);
          fs.writeFileSync(bodyFile, html, 'utf-8');

          const args = [
            path.join(__dirname, '../../scripts/send_mail.py'),
            '--subject', subject,
            '--body-file', bodyFile,
            '--to', tpl.email_to,
            '--html',
            '--config', path.join(__dirname, '../../config/mail.yaml'),
            '--json'
          ];
          if (tpl.email_cc) {
            tpl.email_cc.split(';').filter(Boolean).forEach(addr => args.push('--cc', addr.trim()));
          }

          const proc = spawn('python3', args, { timeout: 30000 });
          let stdout = '', stderr = '';
          proc.stdout.on('data', d => { stdout += d; });
          proc.stderr.on('data', d => { stderr += d; });
          proc.on('close', code => {
            try { fs.unlinkSync(bodyFile); } catch {}
            if (code === 0) {
              try { resolve(JSON.parse(stdout)); }
              catch { resolve({ success: true }); }
            } else {
              reject(new Error(stderr || `exit ${code}`));
            }
          });
          proc.on('error', reject);
        });

        // 更新 last_email_sent
        await pool.query(
          'UPDATE report_template SET last_email_sent = ? WHERE id = ?',
          [todayDate, tpl.id]
        );

        log.info(`[自动邮件] 模板"${tpl.name}"发送成功`);
      } catch (err) {
        log.error(`[自动邮件] 模板"${tpl.name}"发送失败: ${err.message}`);
      }
    }
  } catch (err) {
    log.error(`[自动邮件] 检查失败: ${err.message}`);
  }
}

// 非计时日报数据查询（供自动邮件调用，不经过 HTTP）
async function generateNonTimerReportData(envList, template) {
  const product = template?.product_code || null;
  await assertEnvironments(pool, envList, product);
  const placeholders = envList.map(() => '?').join(', ');
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayStr = yesterday.toISOString().split('T')[0];
  const todayStr = new Date().toISOString().split('T')[0];

  const [pipelineRows] = await pool.query(
    `SELECT p.id, p.name, p.version, p.env_ip, p.status,
            pb.build_number, pb.start_time, pb.end_time, pb.duration, pb.status as build_status
     FROM pipeline_info p
     LEFT JOIN pipeline_build pb ON p.pipeline_id = pb.pipeline_id
       AND DATE(pb.start_time) = DATE(DATE_SUB(CURDATE(), INTERVAL 1 DAY))
     WHERE p.env_ip IN (${placeholders}) AND (? IS NULL OR CASE LOWER(TRIM(p.product)) WHEN 'hci_sec' THEN 'hci' WHEN 'ske' THEN 'ske' WHEN 'ske_business' THEN 'ske' ELSE LOWER(TRIM(p.product)) END = ?) AND p.status IN ('running', 'active', 'enabled')
     ORDER BY p.env_ip, p.name`, [...envList, product, product]
  );
  const pipelinesByEnv = {};
  for (const ip of envList) pipelinesByEnv[ip] = [];
  for (const p of pipelineRows) { if (pipelinesByEnv[p.env_ip]) pipelinesByEnv[p.env_ip].push(p); }

  const [envRows] = await pool.query(
    `SELECT cluster_ip, product_version, monitor_enabled, monitor_nodes, monitor_processes, alerts, last_metric_time
     FROM env_info WHERE cluster_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?)`, [...envList, product, product]
  );
  const envInfoMap = {};
  for (const row of envRows) {
    const { version } = parseVersion(row.product_version);
    let alertData = null;
    try { alertData = typeof row.alerts === 'string' ? JSON.parse(row.alerts) : row.alerts; } catch {}
    let monitorNodes = null;
    try { monitorNodes = typeof row.monitor_nodes === 'string' ? JSON.parse(row.monitor_nodes) : row.monitor_nodes; } catch {}
    envInfoMap[row.cluster_ip] = { version, product_version: row.product_version || '-', monitor_enabled: row.monitor_enabled || 0, monitor_nodes: monitorNodes, monitor_processes: row.monitor_processes || '', alerts: alertData, last_metric_time: row.last_metric_time };
  }

  const [inspectRows] = await pool.query(
    `SELECT id, env_ip, start_time, end_time, total_ulog, success_ulog, fail_ulog, timeout_ulog, total_alert, status
     FROM inspection_result WHERE env_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?) AND DATE(create_time) = DATE(DATE_SUB(CURDATE(), INTERVAL 1 DAY)) ORDER BY env_ip`, [...envList, product, product]
  );

  const clusterInfoMap = await hardwareDb.getBatchClusterBasicInfo(envList);
  const clusterMap = {};
  for (const [ip, info] of clusterInfoMap) {
    clusterMap[ip] = { cluster_ip: ip, product: info.product, node_count: info.node_count };
  }

  const html = buildNonTimerReportHtml({
    envList, yesterdayStr, todayStr, pipelinesByEnv, envInfoMap, inspectRows, clusterMap,
    generatedAt: new Date().toLocaleString('zh-CN')
  });

  if (template?.html_template) {
    const varMap = { date: todayStr, yesterday: yesterdayStr, envList: envList.join(', ') };
    let finalHtml = template.html_template;
    for (const [k, v] of Object.entries(varMap)) {
      finalHtml = finalHtml.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), v);
    }
    if (finalHtml.includes('<html') || finalHtml.includes('<!DOCTYPE')) return { html: finalHtml };
  }
  return { html };
}

// 计时日报数据查询（供自动邮件调用，不经过 HTTP）
async function generateTimerReportData(envList, startDate, template) {
  const product = template?.product_code || null;
  await assertEnvironments(pool, envList, product);
  const placeholders = envList.map(() => '?').join(', ');
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(startDate);
  start.setHours(0, 0, 0, 0);
  const daysDiff = Math.max(0, Math.floor((today - start) / (1000 * 60 * 60 * 24)) + 1);

  const envInfoMap = {};
  if (hardwareDbPool) {
    const clusterInfoMap = await hardwareDb.getBatchClusterBasicInfo(envList);
    for (const [ip, info] of clusterInfoMap) {
      envInfoMap[ip] = { node_count: info.node_count || 0, product: (info.product || '').toUpperCase() };
    }
    const [envRows] = await pool.query(
      `SELECT cluster_ip, product_version FROM env_info WHERE cluster_ip IN (${placeholders}) AND (? IS NULL OR platform_product_code = ?)`, [...envList, product, product]
    );
    for (const row of envRows) {
      if (!envInfoMap[row.cluster_ip]) envInfoMap[row.cluster_ip] = {};
      if (row.product_version) {
        const { version } = parseVersion(row.product_version);
        envInfoMap[row.cluster_ip].version = version;
        envInfoMap[row.cluster_ip].product_version_full = row.product_version.trim();
      }
    }
  }

  const versions = [...new Set(envList.map(ip => envInfoMap[ip]?.version).filter(v => v && v !== '-'))];
  const products = [...new Set(envList.map(ip => envInfoMap[ip]?.product).filter(Boolean))];
  const titleVersion = versions[0] || '6.11.3';
  const titleProduct = products[0] || '';

  const html = buildReportHtml({
    envList, startDate, daysDiff, p1Days: daysDiff, titleProduct, titleVersion,
    bugStats: {}, issueDesc: '', department: '', owner: '', diagnosis: '', tdNotes: '',
    reportNotes: '', suitesByEnv: {}, inspections: [], inspectionsByEnv: {},
    envInfoMap, problemList: [], generatedAt: new Date().toLocaleString('zh-CN')
  });

  if (template?.html_template) {
    const varMap = { titleProduct, titleVersion, daysDiff: String(daysDiff), startDate, date: new Date().toISOString().split('T')[0], envList: envList.join(', ') };
    let finalHtml = template.html_template;
    for (const [k, v] of Object.entries(varMap)) {
      finalHtml = finalHtml.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), v);
    }
    if (finalHtml.includes('<html') || finalHtml.includes('<!DOCTYPE')) return { html: finalHtml };
  }
  return { html };
}
