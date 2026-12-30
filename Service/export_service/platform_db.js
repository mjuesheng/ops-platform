/**
 * 主数据库服务模块
 * 处理dfx_ops_console数据库相关的查询操作
 */

const net = require('node:net');
const productScope = require('../dfx_platform/inspection_product_scope');
const { linkedUrlsSql } = require('../dfx_platform/issue_product_scope');
const mysql = require('mysql2/promise');
const fs = require('fs');
const path = require('path');
const config = require('../../config');

// 数据库配置
const dbConfig = config.getDatabaseConfig();

// 创建连接池
const pool = mysql.createPool({
  host: dbConfig.host,
  port: dbConfig.port || 3306,
  user: dbConfig.user,
  password: dbConfig.password,
  database: dbConfig.database,
  waitForConnections: true,
  connectionLimit: dbConfig.connectionLimit || 10,
  queueLimit: 0,
  idleTimeout: 60000,
  timezone: '+08:00',
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000
});

/**
 * 初始化数据库（创建数据库和表结构）
 * 根据 debug 模式选择初始化的数据库
 */
async function initDatabase({ ensureSchema = true } = {}) {
  const logPrefix = '[数据库初始化]';
  console.log(`${logPrefix} 开始初始化数据库: ${dbConfig.database}`);

  try {
    if (!ensureSchema) {
      const conn = await mysql.createConnection({
        host: dbConfig.host,
        port: dbConfig.port || 3306,
        user: dbConfig.user,
        password: dbConfig.password,
        database: dbConfig.database
      });
      await conn.query('SELECT 1');
      await conn.end();
      console.log(`${logPrefix} 连接检查完成（跳过 schema 初始化）`);
      return;
    }

    // 先连接到MySQL服务器（不指定数据库）
    const conn = await mysql.createConnection({
      host: dbConfig.host,
      port: dbConfig.port || 3306,
      user: dbConfig.user,
      password: dbConfig.password
    });
    

    // 创建数据库（如果不存在）
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbConfig.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    console.log(`${logPrefix} 数据库 ${dbConfig.database} 已就绪`);

    // 切换到目标数据库
    await conn.changeUser({ database: dbConfig.database });

    // 读取并执行schema.sql
    const schemaPath = path.join(__dirname, '..', '..', 'database', 'schema.sql');
    if (fs.existsSync(schemaPath)) {
      const schemaSql = fs.readFileSync(schemaPath, 'utf8');

      // 分割SQL语句（按分号分割，但要处理存储过程等复杂情况）
      const statements = schemaSql
        .split(/;\s*\n/)
        .map(s => s.trim())
        .filter(s => s.length > 0 && !s.startsWith('--') && !s.startsWith('/*'))
        // 跳过创建数据库和USE语句，因为我们已经创建并切换到目标数据库了
        .filter(s => !s.toUpperCase().startsWith('CREATE DATABASE') && !s.toUpperCase().startsWith('USE '));

      for (const statement of statements) {
        try {
          await conn.query(statement);
        } catch (err) {
          // 忽略"表已存在"等错误
          if (!err.message.includes('already exists') && !err.message.includes('Duplicate')) {
            console.warn(`${logPrefix} SQL执行警告: ${err.message.substring(0, 100)}`);
          }
        }
      }
      console.log(`${logPrefix} 表结构初始化完成`);
    }

    await conn.end();
    console.log(`${logPrefix} 数据库初始化成功`);
  } catch (err) {
    console.error(`${logPrefix} 初始化失败: ${err.message}`);
    throw err;
  }
}

// ==================== 环境管理 ====================

/**
 * 获取环境列表
 */
async function getEnvironments() {
  const [rows] = await pool.query(`SELECT * FROM ${productScope.rows('env_info')} ORDER BY create_time DESC`);
  return rows;
}

/**
 * 获取环境信息（按 env_key）
 * 兼容：如果传入的不是 env_key 格式（即不带 cluster-/single- 前缀），按旧 cluster_ip 兜底
 */
async function getEnvironment(envKey) {
  // 兼容旧调用：直接传 cluster_ip（不带前缀）的，按 cluster_ip 兜底
  if (typeof envKey === 'string' && net.isIP(envKey) > 0) {
    const [rows] = await pool.query(
      `SELECT * FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
      [envKey]
    );
    return rows.length > 0 ? rows[0] : null;
  }
  const [rows] = await pool.query(
    `SELECT * FROM ${productScope.rows('env_info')} WHERE env_key = ?`,
    [envKey]
  );
  return rows.length > 0 ? rows[0] : null;
}

/**
 * 添加环境
 * envData 可包含：env_key（必填）、env_type（CLUSTER/SINGLE，默认 CLUSTER）、cluster_ip（单节点为 NULL）
 */
async function addEnvironment(envData) {
  const envKey = envData.env_key;
  const envType = envData.env_type || 'CLUSTER';
  const clusterIp = envData.cluster_ip || null;
  const [result] = await pool.query(
    `INSERT INTO env_info (env_key, env_type, cluster_ip, platform_product_code, create_time, update_time)
     VALUES (?, ?, ?, ?, NOW(), NOW())`,
    [envKey, envType, clusterIp, envData.platform_product_code || null]
  );
  return result.insertId;
}

/**
 * 删除环境（按 env_key）
 */
async function deleteEnvironment(envKey) {
  const isKey = typeof envKey === 'string' && net.isIP(envKey) === 0;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      `SELECT id, env_key FROM env_info WHERE ${isKey ? 'env_key' : 'cluster_ip'} = ?${productScope.writeClause()} FOR UPDATE`, [envKey]);
    if (rows.length) {
      await conn.query('DELETE FROM env_imported_node WHERE env_key = ?', [rows[0].env_key]);
      await conn.query('DELETE FROM env_info WHERE id = ?', [rows[0].id]);
    }
    await conn.commit();
    return rows.length > 0;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
}

/**
 * 查询 env_key 已导入的 node_id 列表
 */
async function getImportedNodeIds(envKey) {
  const [rows] = await pool.query(
    `SELECT node_id FROM ${productScope.rows('env_imported_node')} WHERE env_key = ? ORDER BY node_id ASC`,
    [envKey]
  );
  return rows.map(r => r.node_id);
}

/**
 * 替换 env_key 的选中节点子集：先清旧，再批量插入
 * nodeIds 为空数组时仅清空（语义：明确表示"全量"，清掉历史选中）
 */
async function setImportedNodes(envKey, nodeIds) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    if (productScope.current()) {
      const [env] = await conn.query(
        `SELECT id FROM env_info WHERE env_key = ?${productScope.writeClause()} FOR UPDATE`, [envKey]);
      if (!env.length) throw new Error('当前产品下找不到该环境');
    }
    await conn.query('DELETE FROM env_imported_node WHERE env_key = ?', [envKey]);
    if (Array.isArray(nodeIds) && nodeIds.length > 0) {
      const values = nodeIds.map(id => [envKey, id]);
      await conn.query(
        'INSERT INTO env_imported_node (env_key, node_id) VALUES ?',
        [values]
      );
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

/**
 * 删除 env_key 的所有选中节点记录
 */
async function clearImportedNodes(envKey) {
  const [result] = await pool.query('DELETE FROM env_imported_node WHERE env_key = ?', [envKey]);
  return result.affectedRows;
}

/**
 * 更新环境（按 env_key）
 */
async function updateEnvironment(envKey, envData) {
  const fields = [];
  const values = [];

  Object.keys(envData).forEach(key => {
    fields.push(`${key} = ?`);
    values.push(envData[key]);
  });

  fields.push('update_time = NOW()');
  values.push(envKey);

  // 兼容旧调用：直接传 cluster_ip
  const whereClause = (typeof envKey === 'string' && net.isIP(envKey) > 0)
    ? 'cluster_ip = ?'
    : 'env_key = ?';
  const [result] = await pool.query(
    `UPDATE env_info SET ${fields.join(', ')} WHERE ${whereClause}${productScope.writeClause()}`,
    values
  );
  return result.affectedRows > 0;
}


/**
 * 批量更新采集配置
 * configs[].env_key 优先；兼容旧 configs[].env_ip（按 cluster_ip 匹配）
 */
async function batchUpdateCollectConfig(configs) {
  let updated = 0;
  for (const config of configs) {
    const fields = [];
    const values = [];
    if (config.collect_enabled !== undefined) {
      fields.push('collect_enabled = ?');
      values.push(config.collect_enabled ? 1 : 0);
    }
    if (config.inspect_enabled !== undefined) {
      fields.push('inspect_enabled = ?');
      values.push(config.inspect_enabled ? 1 : 0);
    }
    if (config.notify_enabled !== undefined) {
      fields.push('notify_enabled = ?');
      values.push(config.notify_enabled ? 1 : 0);
    }
    if (config.testclaw_stability_enabled !== undefined) {
      fields.push('testclaw_stability_enabled = ?');
      values.push(config.testclaw_stability_enabled ? 1 : 0);
    }
    if (config.testclaw_reliability_enabled !== undefined) {
      fields.push('testclaw_reliability_enabled = ?');
      values.push(config.testclaw_reliability_enabled ? 1 : 0);
    }
    if (config.csc_stability_enabled !== undefined) {
      fields.push('csc_stability_enabled = ?');
      values.push(config.csc_stability_enabled ? 1 : 0);
    }
    if (config.csc_reliability_enabled !== undefined) {
      fields.push('csc_reliability_enabled = ?');
      values.push(config.csc_reliability_enabled ? 1 : 0);
    }
    if (config.csc_codex_stability_enabled !== undefined) {
      fields.push('csc_codex_stability_enabled = ?');
      values.push(config.csc_codex_stability_enabled ? 1 : 0);
    }
    if (config.csc_codex_reliability_enabled !== undefined) {
      fields.push('csc_codex_reliability_enabled = ?');
      values.push(config.csc_codex_reliability_enabled ? 1 : 0);
    }
    if (fields.length === 0) continue;

    // 优先 env_key，兼容 env_ip
    const whereKey = config.env_key || config.env_ip;
    const isEnvKey = typeof whereKey === 'string' && net.isIP(whereKey) === 0;
    const whereClause = isEnvKey ? 'env_key = ?' : 'cluster_ip = ?';
    values.push(whereKey);
    const [result] = await pool.query(
      `UPDATE env_info SET ${fields.join(', ')} WHERE ${whereClause}${productScope.writeClause()}`,
      values
    );
    if (result.affectedRows > 0) updated++;
  }
  return updated;
}

// ==================== 巡检记录 ====================

/**
 * 获取巡检列表
 */
async function getInspections(filters = {}) {
  // LEFT JOIN inspection_log 算"问题数"（去重后的实际日志条数之和，与详情页"日志列表"对齐）
  // 注意：core_file 不写 inspection_log，单独按 inspection_items.result_count 计入（如果有 core_file 项的话）
  let query = `
    SELECT ir.*,
           COALESCE(il.log_count, 0) + COALESCE(cf.core_count, 0) AS issue_count_total,
           COALESCE(ii.item_count, 0) AS item_count
    FROM ${productScope.rows('inspection_result', 'ir')}
    LEFT JOIN (
      SELECT inspection_id, COUNT(*) AS log_count
      FROM ${productScope.rows('inspection_log')}
      GROUP BY inspection_id
    ) il ON il.inspection_id = ir.id
    LEFT JOIN (
      SELECT inspection_id, COALESCE(SUM(result_count), 0) AS core_count
      FROM ${productScope.rows('inspection_items')}
      WHERE item_code = 'core_file'
      GROUP BY inspection_id
    ) cf ON cf.inspection_id = ir.id
    LEFT JOIN (
      SELECT inspection_id, COUNT(*) AS item_count
      FROM ${productScope.rows('inspection_items')}
      GROUP BY inspection_id
    ) ii ON ii.inspection_id = ir.id
  `;
  const params = [];
  const conditions = [];

  if (filters.env_ip) {
    conditions.push('ir.env_ip LIKE ?');
    params.push(`%${filters.env_ip}%`);
  }
  if (filters.env_type) {
    conditions.push('ir.env_type = ?');
    params.push(filters.env_type);
  }
  if (filters.status) {
    conditions.push('ir.status = ?');
    params.push(filters.status);
  }
  // 服务端分页的列筛选：多选值直接 IN，保证 count 和分页结果一致
  const addList = (column, values) => {
    if (!Array.isArray(values) || values.length === 0) return;
    conditions.push(`${column} IN (${values.map(() => '?').join(',')})`);
    params.push(...values);
  };
  addList('ir.env_ip', filters.env_ip_list);
  addList('ir.env_type', filters.env_type_list);
  addList('ir.status', filters.status_list);
  // 触发方式：scheduled/manual 是展示值，表里存的是 inspector
  if (Array.isArray(filters.trigger_type_list) && filters.trigger_type_list.length === 1) {
    if (filters.trigger_type_list[0] === 'scheduled') {
      conditions.push('ir.inspector = ?');
      params.push('auto-inspect');
    } else if (filters.trigger_type_list[0] === 'manual') {
      conditions.push('(ir.inspector IS NULL OR ir.inspector <> ?)');
      params.push('auto-inspect');
    }
  }
  // 确认状态：已确认/待确认 → confirmed 0/1
  if (Array.isArray(filters.confirm_status_list) && filters.confirm_status_list.length === 1) {
    if (filters.confirm_status_list[0] === '已确认') {
      conditions.push('ir.confirmed = 1');
    } else if (filters.confirm_status_list[0] === '待确认') {
      conditions.push('(ir.confirmed = 0 OR ir.confirmed IS NULL)');
    }
  }
  if (filters.search) {
    const like = `%${filters.search}%`;
    conditions.push('(ir.env_ip LIKE ? OR ir.env_type LIKE ? OR ir.status LIKE ?)');
    params.push(like, like, like);
  }
  if (filters.start_date) {
    conditions.push('ir.create_time >= ?');
    params.push(`${filters.start_date} 00:00:00`);
  }
  if (filters.end_date) {
    conditions.push('ir.create_time <= ?');
    params.push(`${filters.end_date} 23:59:59`);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  // 总数（用于分页）
  const countQuery = `SELECT COUNT(*) as total FROM ${productScope.rows('inspection_result', 'ir')}${conditions.length > 0 ? ' WHERE ' + conditions.join(' AND ') : ''}`;
  const [countRows] = await pool.query(countQuery, params);
  const total = countRows[0].total || 0;

  // 服务端排序白名单；版本/维护人是派生列，不支持跨页排序
  const sortMap = {
    create_time: 'ir.create_time',
    env_ip: 'ir.env_ip',
    env_type: 'ir.env_type',
    status: 'ir.status',
  };
  const sortExpr = sortMap[filters.sort_column] || 'ir.create_time';
  const sortDir = String(filters.sort_direction || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  query += ` ORDER BY ${sortExpr} ${sortDir}, ir.id DESC`;
  const limit = Math.min(500, Math.max(1, parseInt(filters.limit || 50)));
  const page = Math.max(1, parseInt(filters.page || 1));
  const offset = (page - 1) * limit;
  query += ' LIMIT ? OFFSET ?';
  params.push(limit, offset);
  const [rows] = await pool.query(query, params);
  return { data: rows, total };
}

/**
 * 巡检历史的筛选候选值（全量，不随分页变化）
 * 版本/维护人不在本表，由调用方结合 env_info / hardware_db 补齐。
 */
async function getInspectionFacets() {
  const [rows] = await pool.query(
    `SELECT DISTINCT env_ip, env_type, status FROM ${productScope.rows('inspection_result')}
      WHERE env_ip IS NOT NULL AND env_ip <> ''`);
  return rows;
}

/**
 * 获取巡检详情
 */
async function getInspection(inspectionId) {
  const [rows] = await pool.query(
    `SELECT * FROM ${productScope.rows('inspection_result')} WHERE id = ?`,
    [inspectionId]
  );
  return rows.length > 0 ? rows[0] : null;
}


// ==================== 巡检日志 ====================


/**
 * 获取单条巡检日志
 */
async function getInspectionLogById(logId) {
  const [rows] = await pool.query(
    `SELECT id, inspection_id, log_type, log_id, occurrence_count, time_period, td_template,
            hostname, target, type, description, status, errcode_tracing,
            object_type, operator, start_time, end_time,
            object_name, action, state, ha_result, error_code,
            alarm_name, severity_level, suggestion, \`group\`, issue_url, create_time
     FROM ${productScope.rows('inspection_log')} WHERE id = ?`,
    [logId]
  );
  return rows.length > 0 ? rows[0] : null;
}


// ==================== 采集日志 ====================

/**
 * 获取采集日志列表
 */
async function getCollectLogs(filters = {}) {
  // 先把"运行中超过 2 小时"的采集任务标记为 timeout（与 failed 区分）
  // 防止后台轮询挂掉后任务永远卡在 running 状态
  try {
    const [timeoutRows] = await pool.query(
      `SELECT id FROM ${productScope.rows('env_collect_log')}
       WHERE status = 'running'
         AND create_time < DATE_SUB(NOW(), INTERVAL 2 HOUR)`
    );
    if (timeoutRows.length > 0) {
      const ids = timeoutRows.map(r => r.id);
      await pool.query(
        `UPDATE env_collect_log
         SET status = 'timeout', error_msg = CONCAT(IFNULL(error_msg, ''), '【系统超时标记: 采集超过2小时未完成】'), update_time = NOW()
         WHERE id IN (?)`,
        [ids]
      );
    }
  } catch (e) {
    // 超时标记失败不应影响主流程
  }

  let query = `SELECT * FROM ${productScope.rows('env_collect_log')}`;
  const params = [];
  const conditions = [];

  if (filters.env_ip) {
    conditions.push('env_ip LIKE ?');
    params.push(`%${filters.env_ip}%`);
  }
  if (filters.status) {
    conditions.push('status = ?');
    params.push(filters.status);
  }
  if (filters.start_date) {
    conditions.push('collect_date >= ?');
    params.push(filters.start_date);
  }
  if (filters.end_date) {
    conditions.push('collect_date <= ?');
    params.push(filters.end_date);
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  query += ' ORDER BY create_time DESC LIMIT ?';
  params.push(parseInt(filters.limit || 50));

  const [rows] = await pool.query(query, params);
  return rows;
}

/**
 * 检查采集记录是否存在
 * @param {string} envIp - 环境IP
 * @param {string} collectDate - 采集日期
 * @returns {object} { exists: boolean, status: string|null, id: number|null, task_id: string|null } 返回是否存在及状态
 */
async function checkCollectExists(envIp, collectDate) {
  const [rows] = await pool.query(
    `SELECT id, status, task_id FROM ${productScope.rows('env_collect_log')} WHERE env_ip = ? AND collect_date = ? ORDER BY id DESC LIMIT 1`,
    [envIp, collectDate]
  );
  if (rows.length === 0) {
    return { exists: false, status: null, id: null, task_id: null };
  }
  return { exists: true, status: rows[0].status, id: rows[0].id, task_id: rows[0].task_id };
}

/**
 * 创建采集记录
 */
async function createCollectLog(data) {
  const status = data.status || 'running';
  const errorMsg = data.error_msg || null;
  const coreFiles = data.core_files ? JSON.stringify(data.core_files) : null;

  const [result] = await pool.query(
    `INSERT INTO env_collect_log
     (env_ip, task_id, collect_ips, collect_log_date_range, special_collect_ids, collect_vm, collect_core, collect_kernel_core, core_files, status, error_msg, collect_date, create_time)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
    [data.env_ip, data.task_id, data.collect_ips, data.collect_log_date_range, data.special_collect_ids,
     data.collect_vm || 0, data.collect_core || 0, data.collect_kernel_core || 0, coreFiles,
     status, errorMsg, data.collect_date]
  );
  return result.insertId;
}

/**
 * 更新采集状态
 */
async function updateCollectStatus(recordId, status, data = {}) {
  const fields = ['status = ?'];
  const values = [status];

  if (data.process !== undefined) {
    fields.push('process = ?');
    values.push(data.process);
  }
  if (data.download_link !== undefined) {
    fields.push('download_link = ?');
    values.push(data.download_link);
  }
  if (data.error_msg !== undefined) {
    fields.push('error_msg = ?');
    values.push(data.error_msg);
  }

  values.push(recordId);

  const [result] = await pool.query(
    `UPDATE env_collect_log SET ${fields.join(', ')} WHERE id = ?`,
    values
  );
  return result.affectedRows > 0;
}

/**
 * 获取采集记录（用于获取下载链接）
 */
async function getCollectLog(envIp, collectDate) {
  const [rows] = await pool.query(
    `SELECT download_link FROM ${productScope.rows('env_collect_log')}
     WHERE env_ip = ? AND collect_date = ? AND status = 'success' AND download_link IS NOT NULL`,
    [envIp, collectDate]
  );
  return rows.length > 0 ? rows[0] : null;
}

// ==================== 统计查询 ====================

/**
 * 获取巡检统计
 */
async function getInspectionStats() {
  const [totalRows] = await pool.query(`SELECT COUNT(*) as total FROM ${productScope.rows('inspection_result')}`);
  const [todayRows] = await pool.query(
    `SELECT COUNT(*) as todayCount FROM ${productScope.rows('inspection_result')} WHERE DATE(create_time) = CURDATE()`
  );
  const [failureRows] = await pool.query(
    `SELECT COALESCE(SUM(fail_ulog), 0) as totalFailures FROM ${productScope.rows('inspection_result')}`
  );
  const [alertRows] = await pool.query(
    `SELECT COALESCE(SUM(total_alert), 0) as totalAlerts FROM ${productScope.rows('inspection_result')}`
  );

  return {
    total: totalRows[0].total,
    todayCount: todayRows[0].todayCount,
    totalFailures: failureRows[0].totalFailures,
    totalAlerts: alertRows[0].totalAlerts
  };
}

/**
 * 获取启用采集的环境列表
 * 返回 env_key（抽象键）+ env_type + cluster_ip（单节点为 NULL）+ env_ip（兼容旧调用，集群=cluster_ip，单节点=env_key）
 */
async function getCollectEnabledEnvs() {
  const [rows] = await pool.query(
    `SELECT env_key, env_type, cluster_ip FROM ${productScope.rows('env_info')} WHERE collect_enabled = 1`
  );
  // 兼容：旧调用方读 env_ip 字段，集群环境填 cluster_ip，单节点填 env_key
  return rows.map(r => ({
    env_key: r.env_key,
    env_type: r.env_type,
    cluster_ip: r.cluster_ip,
    env_ip: r.cluster_ip || r.env_key
  }));
}

/**
 * 批量更新环境版本
 * @param {Map<string, string>} versionMap - envKey -> product_version（兼容旧 clusterIp key）
 */
async function batchUpdateEnvVersion(versionMap) {
  for (const [key, version] of versionMap) {
    // env_key 格式判定
    const isEnvKey = typeof key === 'string' && net.isIP(key) === 0;
    if (isEnvKey) {
      await pool.query(
        `UPDATE env_info SET product_version = ?, update_time = NOW() WHERE env_key = ?${productScope.writeClause()}`,
        [version, key]
      );
    } else {
      // 兼容旧 clusterIp key
      await pool.query(
        `UPDATE env_info SET product_version = ?, update_time = NOW() WHERE cluster_ip = ?${productScope.writeClause()}`,
        [version, key]
      );
    }
  }
}

// ==================== GitLab Issues 同步缓存 ====================

/**
 * 批量 upsert issue（按 repo_name+iid 唯一键）
 * @param {Array} issues - issue 数组，每项包含 repo_name/iid/title/description/state/author/author_name/labels/web_url/created_at/repo_project
 */
async function upsertGitlabIssues(issues) {
  if (!Array.isArray(issues) || issues.length === 0) return 0;
  let affected = 0;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    // 单条超长字段不应该让整批回滚：定长列按字符截断，描述列已是 mediumtext
    const cut = (v, n) => (v == null ? null : String(v).slice(0, n));
    for (const it of issues) {
      const labels = Array.isArray(it.labels) ? it.labels.join(',') : (it.labels || null);
      const [res] = await conn.query(
        `INSERT INTO gitlab_issues
          (repo_name, repo_project, iid, title, description, state, author, author_name, labels, web_url, created_at, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           repo_project=VALUES(repo_project),
           title=VALUES(title), description=VALUES(description), state=VALUES(state),
           author=VALUES(author), author_name=VALUES(author_name), labels=VALUES(labels),
           web_url=VALUES(web_url), created_at=VALUES(created_at), synced_at=NOW()`,
        [
          cut(it.repo_name, 64), cut(it.repo_project, 255), it.iid,
          cut(it.title || '', 512), cut(it.description, 4000000),
          cut(it.state || 'opened', 16), cut(it.author, 128), cut(it.author_name, 128),
          cut(labels, 512), cut(it.web_url || '', 512), it.created_at || null
        ]
      );
      if (res.affectedRows > 0) affected++;
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  return affected;
}

/**
 * 删除同一仓库（repo_project）下旧仓库名的残留行。
 * 唯一键是 (repo_name, iid)，仓库改名后旧行不会被 upsert 覆盖，会以旧名字重复出现。
 */
async function deleteGitlabIssuesByOtherRepoName(repoProject, repoName) {
  if (!repoProject || !repoName) return 0;
  const [res] = await pool.query(
    'DELETE FROM gitlab_issues WHERE repo_project = ? AND repo_name <> ?',
    [repoProject, repoName]
  );
  return res.affectedRows || 0;
}

/**
 * 删除同一仓库名（repo_name）下旧项目地址的残留行。
 * 仓库项目地址被改掉（而不是改名）时，旧 repo_project 的行不会进入同步范围。
 */
async function deleteGitlabIssuesByOtherRepoProject(repoName, repoProject) {
  if (!repoName || !repoProject) return 0;
  const [res] = await pool.query(
    'DELETE FROM gitlab_issues WHERE repo_name = ? AND repo_project <> ?',
    [repoName, repoProject]
  );
  return res.affectedRows || 0;
}

/**
 * 已同步 issue 里「author_name -> GitLab 用户名」的映射，用于设置页
 * 反推每个人的 GitLab 用户名（同一名字取出现次数最多的）。
 */
async function getGitlabAuthorNameMap() {
  const [rows] = await pool.query(
    'SELECT author, author_name, COUNT(*) AS n FROM gitlab_issues GROUP BY author, author_name'
  );
  const map = new Map();
  rows.forEach(r => {
    const name = String(r.author_name || '').trim();
    if (!name) return;
    const prev = map.get(name);
    const n = Number(r.n) || 0;
    if (!prev || n > prev.n) map.set(name, { author: String(r.author || '').trim(), n });
  });
  return map;
}

/**
 * 按 GitLab 域名反推「author_name -> 用户名」，用于决定能否按作者同步。
 * 不同 GitLab 实例的同一个人用户名可能不同，所以不能只存全局一份。
 */
async function getGitlabAuthorHostMap() {
  const [rows] = await pool.query(
    'SELECT repo_project, author, author_name, COUNT(*) AS n FROM gitlab_issues'
    + ' GROUP BY repo_project, author, author_name'
  );
  const map = new Map(); // host(含 scheme) -> Map(author_name -> { author, n })
  rows.forEach(r => {
    const name = String(r.author_name || '').trim();
    if (!name) return;
    let host = '';
    try { const u = new URL(r.repo_project); host = `${u.protocol}//${u.host}`; } catch (_) { return; }
    if (!map.has(host)) map.set(host, new Map());
    const hmap = map.get(host);
    const prev = hmap.get(name);
    const n = Number(r.n) || 0;
    if (!prev || n > prev.n) hmap.set(name, { author: String(r.author || '').trim(), n });
  });
  return map;
}

/**
 * 列出 DB 中的 issue（可选过滤 team_members / repo / state）
 * @param {Object} opts - { teamMembers:Set, repoName, state, author, includeDescription }
 *   includeDescription 为 false 时不查 description（列表场景避免拖 10MB+ 描述，展开时按 issue 单独取）
 */
async function listGitlabIssues(opts = {}) {
  const where = [];
  const params = [];
  if (opts.repoRules) {
    if (!opts.repoRules.length) return [];
    const clauses = [];
    for (const { project, labels } of opts.repoRules) {
      params.push(project);
      if (labels.length) {
        const tagged = labels.map(() => 'FIND_IN_SET(?, labels)>0');
        clauses.push('(repo_project=? AND (' + tagged.join(' OR ') + ' OR web_url IN (' + linkedUrlsSql(opts.productCode) + ')))');
        params.push(...labels, opts.productCode);
      } else {
        clauses.push('repo_project=?');
      }
    }
    where.push('(' + clauses.join(' OR ') + ')');
  }
  if (opts.teamMembers && opts.teamMembers.size > 0) {
    const places = Array.from(opts.teamMembers).map(() => '?').join(',');
    where.push(`(author IN (${places}) OR author_name IN (${places}))`);
    const members = Array.from(opts.teamMembers);
    params.push(...members, ...members);
  }
  if (opts.repoName) { where.push('repo_name = ?'); params.push(opts.repoName); }
  if (opts.repoProject) { where.push('repo_project = ?'); params.push(opts.repoProject); }
  if (opts.state) { where.push('state = ?'); params.push(opts.state); }
  if (opts.author) { where.push('(author = ? OR author_name = ?)'); params.push(opts.author, opts.author); }
  const columns = opts.includeDescription === false
    ? 'repo_name, repo_project, iid, title, state, author, author_name, labels, web_url, created_at, synced_at'
    : 'repo_name, repo_project, iid, title, description, state, author, author_name, labels, web_url, created_at, synced_at';
  const sql = `SELECT ${columns}
                 FROM gitlab_issues`
              + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
              + ` ORDER BY created_at DESC`;
  const [rows] = await pool.query(sql, params);
  // labels 字符串转数组
  return rows.map(r => ({
    ...r,
    labels: r.labels ? r.labels.split(',').map(s => s.trim()).filter(s => s) : []
  }));
}

/**
 * 读取单条 issue 的描述（列表不返回 description 时展开行按需取）。
 * @returns {Promise<string|null>} 不存在返回 null
 */
async function getGitlabIssueDescription(repoName, iid) {
  if (!repoName || !Number.isFinite(Number(iid))) return null;
  const [rows] = await pool.query(
    'SELECT description FROM gitlab_issues WHERE repo_name = ? AND iid = ? LIMIT 1',
    [repoName, Number(iid)]
  );
  if (!rows.length) return null;
  return rows[0].description || '';
}

/**
 * 读取定时同步配置（单行）
 */
async function getGitlabIssuesSyncConfig() {
  const [rows] = await pool.query('SELECT interval_minutes, last_sync_at, last_sync_status, last_sync_msg, last_sync_count, update_time FROM gitlab_issues_sync_config WHERE id = 1');
  return rows[0] || { interval_minutes: 0 };
}

/**
 * 更新定时同步配置
 */
async function updateGitlabIssuesSyncConfig(opts = {}) {
  const fields = [];
  const params = [];
  if (typeof opts.intervalMinutes === 'number') { fields.push('interval_minutes = ?'); params.push(opts.intervalMinutes); }
  if (opts.lastSyncAt !== undefined) { fields.push('last_sync_at = ?'); params.push(opts.lastSyncAt); }
  if (opts.lastSyncStatus !== undefined) { fields.push('last_sync_status = ?'); params.push(opts.lastSyncStatus); }
  if (opts.lastSyncMsg !== undefined) { fields.push('last_sync_msg = ?'); params.push(opts.lastSyncMsg); }
  if (opts.lastSyncCount !== undefined) { fields.push('last_sync_count = ?'); params.push(opts.lastSyncCount); }
  if (fields.length === 0) return;
  params.push(1);
  await pool.query(`UPDATE gitlab_issues_sync_config SET ${fields.join(', ')} WHERE id = ?`, params);
}

module.exports = {
  pool,
  initDatabase,
  // 环境管理
  getEnvironments,
  getEnvironment,
  addEnvironment,
  updateEnvironment,
  deleteEnvironment,
  getImportedNodeIds,
  setImportedNodes,
  clearImportedNodes,
  batchUpdateCollectConfig,
  // 巡检记录
  getInspections,
  getInspectionFacets,
  getInspection,
  // 巡检日志
  getInspectionLogById,
  // 采集日志
  getCollectLogs,
  checkCollectExists,
  createCollectLog,
  updateCollectStatus,
  getCollectLog,
  // 统计
  getInspectionStats,
  getCollectEnabledEnvs,
  batchUpdateEnvVersion,
  // GitLab Issues 同步缓存
  upsertGitlabIssues,
  listGitlabIssues,
  getGitlabIssueDescription,
  getGitlabAuthorNameMap,
  deleteGitlabIssuesByOtherRepoName,
  deleteGitlabIssuesByOtherRepoProject,
  getGitlabAuthorHostMap,
  getGitlabIssuesSyncConfig,
  updateGitlabIssuesSyncConfig
};
