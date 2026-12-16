/**
 * 日志处理器模块
 * 实现HCI和SCP日志的去重逻辑
 */

const template = require('./template');
const hardwareDb = require('./hardware_db');

/**
 * 按 az_name（HCI 集群 IP）查 environment.version 拼 HCI 版本信息文本
 * - az_name 为空 → '不涉及'（SCP 默认）
 * - az_name 非空但查不到 → '集群IP：xxx\n版本：未知（environment 表无记录）'
 * - 查到 → '集群IP：xxx\n版本：yyy'
 */
async function buildHciVersionInfo(logs, primaryLog) {
  const hciIp = (primaryLog && primaryLog.az_name) ||
    (logs.find(l => l && l.az_name) || {}).az_name || '';
  if (!hciIp) return '不涉及';
  try {
    const versionMap = await hardwareDb.getBatchEnvVersionByClusterIp([hciIp]);
    const version = versionMap.get(hciIp);
    if (version) {
      return `集群IP：${hciIp}\n版本：${version}`;
    }
    return `集群IP：${hciIp}\n版本：未知（environment 表无记录）`;
  } catch (e) {
    return `集群IP：${hciIp}\n版本：查询失败（${e.message || 'DB error'}）`;
  }
}

/**
 * 时间戳转本地时间字符串 (YYYY-MM-DD HH:MM:SS)
 * @param {number} timestamp - Unix时间戳（秒）
 * @returns {string} 本地时间字符串
 */
function formatLocalTime(timestamp) {
  const dt = new Date(timestamp * 1000);
  const year = dt.getFullYear();
  const month = String(dt.getMonth() + 1).padStart(2, '0');
  const day = String(dt.getDate()).padStart(2, '0');
  const hours = String(dt.getHours()).padStart(2, '0');
  const minutes = String(dt.getMinutes()).padStart(2, '0');
  const seconds = String(dt.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * 归一化日志 description，把动态字段（IP / VM 名 / 容量 / 快照 / 磁盘文件 / 重试次数 / 租户 ID / 管理员 ID）
 * 模板化为占位符，用于 dedup key 计算让相似失败原因归为一类。
 * @param {string} description - 原始描述
 * @returns {string} 归一化后的描述（折叠空白、截前 200 字符）
 */
function normalizeLogDescription(description) {
  let s = description || '';
  // IPv4 → <IP>（先处理避免被括号规则把 IP 跟名字一起吞掉）
  s = s.replace(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '<IP>');
  // 英文括号 / 中文括号里的内容（设备名 / VM 名 / 标识） → <NAME> / <VM_NAME>
  s = s.replace(/\([^)]*\)/g, '(<NAME>)');
  s = s.replace(/（[^）]*）/g, '（<VM_NAME>）');
  // 容量数字 + GB/MB/TB/KB（兼容无空格）
  s = s.replace(/\d+(?:\.\d+)?\s*(?:GB|MB|TB|KB|gb|mb|tb|kb)/g, '<CAPACITY>');
  // 快照名 auto_YYYY-MM-DD_HH-MM-SS
  s = s.replace(/auto_\d{4}-\d{2}-\d{2}[_-]\d{2}[-_]\d{2}[-_]\d{2}/g, '<SNAPSHOT>');
  // 磁盘 / 镜像文件
  s = s.replace(/[\w./-]+\.(?:qcow2|img|raw|iso|tgz|tar\.gz)/g, '<DISK>');
  // 剩余重试次数
  s = s.replace(/剩余重试次数：\d+/g, '剩余重试次数：<RETRY_COUNT>');
  // SCP 租户 / 管理员 ID
  s = s.replace(/删除租户\s+tenant_\d+/g, '删除租户 <TENANT_ID>');
  s = s.replace(/删除运营管理员\s+msp_\d+/g, '删除运营管理员 <ADMIN_ID>');
  // 折叠连续换行 / 空白
  s = s.replace(/\n{2,}/g, '\n').replace(/[ \t]{2,}/g, ' ');
  return s.trim().replace(/\s+/g, ' ').slice(0, 200);
}

/**
 * 构造 issue 描述 2.3 节"环境IP信息"段落，包含 SSH_INFO 块
 * @param {string} hostname - 环境 IP
 * @param {object} sshInfo - SSH 信息 { port, user, password }，可选
 * @returns {string} 形如 "198.51.100.161\n\n[SSH_INFO]\nIP: ...\nPORT: ...\nUSER: ...\nPASSWORD: ...\n[/SSH_INFO]"
 */
function buildEnvIpInfoWithSsh(hostname, sshInfo) {
  if (!hostname) return '';
  if (!sshInfo || !sshInfo.user || !sshInfo.password) return hostname;
  const port = sshInfo.port || 22;
  // HCI/SCP 环境的登录密码需带 sangfornetwork 后缀（与 ops.js 巡检详情一致）
  const rawPwd = sshInfo.password;
  const sshPwd = rawPwd.includes('sangfornetwork') ? rawPwd : `${rawPwd}sangfornetwork`;
  return `${hostname}\n\n[SSH_INFO]\nIP: ${hostname}\nPORT: ${port}\nUSER: ${sshInfo.user}\nPASSWORD: ${sshPwd}\n[/SSH_INFO]`;
}

// ==================== HCI 日志处理器 ====================

/**
 * HCI Ulog日志去重处理
 * @param {Array} logs - 日志数组
 * @param {number} thresholdSeconds - 超时阈值（秒）
 * @param {string} hciVersionInfo - HCI版本信息（可选）
 */
function processHciUlog(logs, thresholdSeconds = 7200, hciVersionInfo = null, sshInfo = null) {
  const duplicates = {};
  const timeoutLogs = [];
  const versionInfo = hciVersionInfo || 'SSH获取版本信息';

  console.log(`[DEBUG] processHciUlog: 输入日志数=${logs.length}, 版本信息=${versionInfo ? '已获取' : '未获取'}`);

  // 统计各状态数量
  const statusCount = {};
  for (const log of logs) {
    const s = log.status;
    statusCount[s] = (statusCount[s] || 0) + 1;
  }
  console.log(`[DEBUG] status分布: ${JSON.stringify(statusCount)}`);

  // 处理超时日志：执行时间超过阈值的复制一份标记为超时
  for (const log of logs) {
    // 检查是否超时
    if (log.start && log.end) {
      const startTime = typeof log.start === 'number' ? log.start : parseInt(log.start);
      const endTime = typeof log.end === 'number' ? log.end : parseInt(log.end);
      const executionSeconds = endTime - startTime;

      if (executionSeconds > thresholdSeconds) {
        const timeoutLog = { ...log, status: 4, execution_time: Math.round(executionSeconds / 3600 * 100) / 100 };
        timeoutLogs.push(timeoutLog);
      }
    }
  }
  console.log(`[DEBUG] 超时日志数=${timeoutLogs.length}`);

  // 合并原始日志和超时日志
  const allLogs = [...logs, ...timeoutLogs];
  console.log(`[DEBUG] 合并后日志数=${allLogs.length}`);

  // 过滤失败和超时的日志，按唯一键分组
  let keptCount = 0;
  for (const log of allLogs) {
    // 跳过成功(2/100)和进行中(1)的日志
    const status = log.status;
    const statusStr = String(status).toLowerCase();

    // 只保留失败(3/-1)和超时(4)的日志
    // status: 1=进行中, 2=完成, 3=失败, 4=超时, 100=成功, -1=失败
    if (status === 2 || status === 100 || status === 1 ||
        statusStr === '完成' || statusStr === 'finish' || statusStr === 'success') {
      continue;
    }

    // 调试：输出被保留的日志状态
    if (keptCount < 5) {
      console.log(`[DEBUG] 保留日志: status=${status}, type=${log.type}, desc=${(log.description || '').substring(0, 50)}`);
    }
    keptCount++;

    // 规范化description
    const description = normalizeLogDescription(log.description || '');

    // 去重错误码
    let errcodeTracing = log.errcode_tracing || '';
    if (errcodeTracing) {
      const codes = errcodeTracing.split('/').filter(c => c);
      errcodeTracing = [...new Set(codes)].join('/');
    }

    // 创建唯一键：纳入归一化后的 description，让"同一对象类型+同一操作+同一错误码但失败原因不同"的日志分开展示
    // 例如升级同一对象、错误码均为空但描述分别是"超时"和"权限不足"的情况
    const uniqueKey = `${log.object_type || ''}|${log.type || ''}|${errcodeTracing}|${description}`;

    if (!duplicates[uniqueKey]) {
      duplicates[uniqueKey] = [];
    }
    duplicates[uniqueKey].push(log);
  }

  console.log(`[DEBUG] HCI去重后的唯一键数=${Object.keys(duplicates).length}`);
  console.log(`[DEBUG] HCI保留的日志总数=${keptCount}`);

  // 生成去重结果
  const result = [];
  for (const [key, logs] of Object.entries(duplicates)) {
    const primaryLog = logs[0];

    // 收集时间
    const timestamps = [];
    const targets = new Set();
    for (const log of logs) {
      if (log.start) {
        const ts = typeof log.start === 'number' ? log.start : parseInt(log.start);
        if (!isNaN(ts)) timestamps.push(ts);
      }
      if (log.target) targets.add(log.target);
    }

    // 时间范围
    let timePeriod = '';
    let maxExecutionTime = 0;
    for (const log of logs) {
      if (log.execution_time && log.execution_time > maxExecutionTime) {
        maxExecutionTime = log.execution_time;
      }
    }

    if (maxExecutionTime > 0) {
      timePeriod = `最长执行时间: ${maxExecutionTime}小时`;
    } else if (timestamps.length > 0) {
      const minTs = Math.min(...timestamps);
      const maxTs = Math.max(...timestamps);
      const minTime = formatLocalTime(minTs);
      const maxTime = formatLocalTime(maxTs);
      timePeriod = minTs === maxTs ? minTime : `${minTime} 至 ${maxTime}`;
    }

    // 去重错误码
    let errcodeTracing = primaryLog.errcode_tracing || '';
    if (errcodeTracing) {
      const codes = errcodeTracing.split('/').filter(c => c);
      errcodeTracing = [...new Set(codes)].join('/');
    }

    // 生成模板
    const tdTemplate = generateHciUlogTemplate(logs, primaryLog, versionInfo, sshInfo);

    result.push({
      id: primaryLog.id,
      log_type: 'hci_ulog',
      result: {
        hostid: primaryLog.hostid,
        hostname: primaryLog.hostname,
        target: primaryLog.target,
        description: primaryLog.description,
        type: primaryLog.type,
        object_type: primaryLog.object_type,
        operator: primaryLog.user || '',
        start_time: primaryLog.start ? formatLocalTime(typeof primaryLog.start === 'number' ? primaryLog.start : parseInt(primaryLog.start)) : '',
        end_time: primaryLog.end ? formatLocalTime(typeof primaryLog.end === 'number' ? primaryLog.end : parseInt(primaryLog.end)) : '',
        status: primaryLog.status === 4 ? '超时' : '失败',
        start: primaryLog.start,
        end: primaryLog.end,
        errcode_tracing: errcodeTracing,
        execution_time: maxExecutionTime || null
      },
      occurrence_count: logs.length,
      time_period: timePeriod,
      td_template: tdTemplate
    });
  }

  return result;
}

/**
 * HCI Alert日志去重处理
 * @param {Array} logs - 日志数组
 * @param {string} hciVersionInfo - HCI版本信息（可选）
 */
function processHciAlert(logs, hciVersionInfo = null, sshInfo = null) {
  const duplicates = {};
  const versionInfo = hciVersionInfo || 'SSH获取版本信息';

  // 过滤已读(status=1)的告警，按唯一键分组
  for (const log of logs) {
    // 跳过已读告警
    if (log.status === 1) {
      continue;
    }

    // 规范化description
    const description = normalizeLogDescription(log.description || '');

    // 创建唯一键：纳入归一化后的 description，让相同对象类型但不同 IP / VM 名导致的"看似不同"告警归为一类
    const uniqueKey = `${log.object_type || ''}|${log.type || ''}|${description}`;

    if (!duplicates[uniqueKey]) {
      duplicates[uniqueKey] = [];
    }
    duplicates[uniqueKey].push(log);
  }

  // 生成去重结果
  const result = [];
  for (const [key, logs] of Object.entries(duplicates)) {
    const primaryLog = logs[0];

    // 收集时间和目标
    const timestamps = [];
    const targets = new Set();
    for (const log of logs) {
      if (log.start) {
        const ts = typeof log.start === 'number' ? log.start : parseInt(log.start);
        if (!isNaN(ts)) timestamps.push(ts);
      }
      if (log.target) targets.add(log.target);
    }

    // 时间范围
    let timePeriod = '';
    if (timestamps.length > 0) {
      const minTs = Math.min(...timestamps);
      const maxTs = Math.max(...timestamps);
      const minTime = formatLocalTime(minTs);
      const maxTime = formatLocalTime(maxTs);
      timePeriod = minTs === maxTs ? minTime : `${minTime} 至 ${maxTime}`;
    }

    // 生成模板
    const tdTemplate = generateHciAlertTemplate(logs, primaryLog, versionInfo, sshInfo);

    result.push({
      id: primaryLog.id,
      log_type: 'hci_alert',
      result: {
        hostid: primaryLog.hostid,
        hostname: primaryLog.hostname,
        target: primaryLog.target,
        description: primaryLog.description,
        type: primaryLog.type,
        status: primaryLog.status,
        start: primaryLog.start,
        end: primaryLog.end
      },
      occurrence_count: logs.length,
      time_period: timePeriod,
      td_template: tdTemplate
    });
  }

  return result;
}

// ==================== SCP 日志处理器 ====================

/**
 * SCP Ulog日志去重处理
 * @param {Array} logs - 日志数组
 * @param {number} thresholdSeconds - 超时阈值（秒）
 * @param {string} scpVersionInfo - SCP版本信息（可选）
 */
async function processScpUlog(logs, thresholdSeconds = 7200, scpVersionInfo = null, sshInfo = null, ip = '') {
  const duplicates = {};
  const timeoutLogs = [];
  const versionInfo = scpVersionInfo || 'SSH获取版本信息';

  // 过滤登录日志
  const filterLogs = ['登录'];

  // 处理超时日志
  for (const log of logs) {
    if (log.begin_time && log.end_time) {
      const startTime = new Date(log.begin_time).getTime() / 1000;
      const endTime = new Date(log.end_time).getTime() / 1000;
      const executionSeconds = endTime - startTime;

      if (executionSeconds > thresholdSeconds) {
        const timeoutLog = { ...log, status: 4, execution_time: Math.round(executionSeconds / 3600 * 100) / 100 };
        timeoutLogs.push(timeoutLog);
      }
    }
  }

  // 合并日志
  const allLogs = [...logs, ...timeoutLogs];

  // 过滤失败的日志，按唯一键分组
  for (const log of allLogs) {
    // 跳过成功完成的
    if (log.state === 'finish') {
      continue;
    }

    // 跳过登录日志
    if (filterLogs.some(f => log.action && log.action.includes(f))) {
      continue;
    }

    // 规范化description（含 IP / 容量 / 重试次数 / 租户 ID / 管理员 ID 等模糊化）
    const description = normalizeLogDescription(log.description || '');

    // 创建唯一键
    const uniqueKey = `${description}|${log.state || ''}|${log.error_code || ''}`;

    if (!duplicates[uniqueKey]) {
      duplicates[uniqueKey] = [];
    }
    duplicates[uniqueKey].push(log);
  }

  // 生成去重结果
  const result = [];
  for (const [key, logs] of Object.entries(duplicates)) {
    const primaryLog = logs[0];

    // 收集时间
    const timestamps = [];
    for (const log of logs) {
      if (log.begin_time) {
        const ts = new Date(log.begin_time).getTime() / 1000;
        if (!isNaN(ts)) timestamps.push(ts);
      }
    }

    // 时间范围
    let timePeriod = '';
    let maxExecutionTime = 0;
    for (const log of logs) {
      if (log.execution_time && log.execution_time > maxExecutionTime) {
        maxExecutionTime = log.execution_time;
      }
    }

    if (maxExecutionTime > 0) {
      timePeriod = `最长执行时间: ${maxExecutionTime}小时`;
    } else if (timestamps.length > 0) {
      const minTs = Math.min(...timestamps);
      const maxTs = Math.max(...timestamps);
      const minTime = formatLocalTime(minTs);
      const maxTime = formatLocalTime(maxTs);
      timePeriod = minTs === maxTs ? minTime : `${minTime} 至 ${maxTime}`;
    }

    // 生成模板
    const tdTemplate = await generateScpUlogTemplate(logs, primaryLog, versionInfo, sshInfo, ip);

    result.push({
      id: primaryLog.log_uuid,
      log_type: 'scp_ulog',
      result: {
        module: primaryLog.module,
        object_type: primaryLog.object_type,
        object_id: primaryLog.object_id,
        object_name: primaryLog.object_name,
        description: primaryLog.description,
        state: primaryLog.state,
        begin_time: primaryLog.begin_time,
        end_time: primaryLog.end_time,
        action: primaryLog.action,
        error_code: primaryLog.error_code,
        status: primaryLog.status === 4 ? '超时' : '失败',
        execution_time: maxExecutionTime || null
      },
      occurrence_count: logs.length,
      time_period: timePeriod,
      td_template: tdTemplate
    });
  }

  return result;
}

/**
 * SCP Alert日志去重处理
 * @param {Array} logs - 日志数组
 * @param {string} scpVersionInfo - SCP版本信息（可选）
 */
async function processScpAlert(logs, scpVersionInfo = null, sshInfo = null, ip = '') {
  const duplicates = {};
  const versionInfo = scpVersionInfo || 'SSH获取版本信息';

  for (const log of logs) {
    // 规范化description，把 IP / VM 名 / 容量等动态字段模糊化后纳入 dedup key
    const description = normalizeLogDescription(log.description || '');

    // 创建唯一键：保留 alarm_name / object_name 维度（用户可能按告警名过滤），并加归一化 description
    const uniqueKey = `${log.alarm_name || ''}|${log.object_type || ''}|${log.object_name || ''}|${log.severity_level || ''}|${description}`;

    if (!duplicates[uniqueKey]) {
      duplicates[uniqueKey] = [];
    }
    duplicates[uniqueKey].push(log);
  }

  // 生成去重结果
  const result = [];
  for (const [key, logs] of Object.entries(duplicates)) {
    const primaryLog = logs[0];

    // 收集时间
    const timestamps = [];
    for (const log of logs) {
      if (log.begin_time) {
        const ts = new Date(log.begin_time).getTime() / 1000;
        if (!isNaN(ts)) timestamps.push(ts);
      }
    }

    // 时间范围
    let timePeriod = '';
    if (timestamps.length > 0) {
      const minTs = Math.min(...timestamps);
      const maxTs = Math.max(...timestamps);
      const minTime = formatLocalTime(minTs);
      const maxTime = formatLocalTime(maxTs);
      timePeriod = minTs === maxTs ? minTime : `${minTime} 至 ${maxTime}`;
    }

    // 生成模板
    const tdTemplate = await generateScpAlertTemplate(logs, primaryLog, versionInfo, sshInfo, ip);

    result.push({
      id: primaryLog.log_id || primaryLog.alarm_id,
      log_type: 'scp_alert',
      result: {
        alarm_id: primaryLog.alarm_id,
        alarm_name: primaryLog.alarm_name,
        object_type: primaryLog.object_type,
        object_name: primaryLog.object_name,
        severity_level: primaryLog.severity_level,
        status: primaryLog.status,
        description: primaryLog.description,
        begin_time: primaryLog.begin_time,
        end_time: primaryLog.end_time,
        group: primaryLog.group,
        metric_fqn: primaryLog.metric_fqn,
        suggestion: primaryLog.suggestion
      },
      occurrence_count: logs.length,
      time_period: timePeriod,
      td_template: tdTemplate
    });
  }

  return result;
}

// ==================== 模板生成辅助函数 ====================

function generateHciUlogTemplate(logs, primaryLog, hciVersionInfo = 'SSH获取版本信息', sshInfo = null) {
  const timestamps = [];
  const targets = new Set();

  for (const log of logs) {
    if (log.start) {
      const ts = typeof log.start === 'number' ? log.start : parseInt(log.start);
      if (!isNaN(ts)) {
        timestamps.push(ts);
        const dt = new Date(ts * 1000);
      }
    }
    if (log.target) targets.add(log.target);
  }

  const timeSet = new Set();
  for (const ts of timestamps) {
    timeSet.add(formatLocalTime(ts));
  }

  const problemTimes = Array.from(timeSet).sort().slice(0, 10).join('\n');
  const problemCount = logs.length;
  const isBlocking = problemCount > 20 ? '是' : '否';
  const targetList = Array.from(targets).sort().join('\n');

  // 操作日志文本
  let opLogText = '';
  const stateMap = { '2': '完成', '3': '失败', '4': '超时' };

  for (let i = 0; i < Math.min(5, logs.length); i++) {
    const log = logs[i];
    const startStr = log.start ? formatLocalTime(typeof log.start === 'number' ? log.start : parseInt(log.start)) : '';
    const endStr = log.end ? formatLocalTime(typeof log.end === 'number' ? log.end : parseInt(log.end)) : '';

    opLogText += `\`\`\`
状态：\t${stateMap[log.status] || log.status}
行为：\t${log.type || ''}
开始时间：\t${startStr}
结束时间：\t${endStr}
操作人：\t${log.user || ''} (${log.hostname || ''})
主机：\t${log.hostname || ''}
对象类型：\t${log.object_type || ''}
对象：\t${log.target || ''}
描述：\t${log.description || ''}
错误码：\t${log.errcode_tracing || ''}
\`\`\`
`;
  }

  return template.generateHciUlogTemplate({
    isBlocking,
    hciVersionInfo,
    scpVersionInfo: '不涉及',
    envIpInfo: buildEnvIpInfoWithSsh(primaryLog.hostname, sshInfo),
    problemCount,
    problemTimes,
    ulogType: primaryLog.type || '',
    targetSet: targetList,
    opLogText,
    problemPhenomenon: `${primaryLog.type || ''}失败：${primaryLog.description || ''}`,
    expectedPhenomenon: `${primaryLog.type || ''}应该要成功，除非是环境或工具问题`
  });
}

function generateHciAlertTemplate(logs, primaryLog, hciVersionInfo = 'SSH获取版本信息', sshInfo = null) {
  const timestamps = [];
  const targets = new Set();

  for (const log of logs) {
    if (log.start) {
      const ts = typeof log.start === 'number' ? log.start : parseInt(log.start);
      if (!isNaN(ts)) timestamps.push(ts);
    }
    if (log.target) targets.add(log.target);
  }

  const timeSet = new Set();
  for (const ts of timestamps) {
    timeSet.add(formatLocalTime(ts));
  }

  const problemTimes = Array.from(timeSet).sort().slice(0, 10).join('\n');
  const problemCount = logs.length;
  const isBlocking = problemCount > 20 ? '是' : '否';
  const targetList = Array.from(targets).sort().join('\n');

  // 告警日志文本
  let alertLogText = '';
  for (let i = 0; i < Math.min(5, logs.length); i++) {
    const log = logs[i];
    const startStr = log.start ? formatLocalTime(typeof log.start === 'number' ? log.start : parseInt(log.start)) : '';
    const endStr = log.end ? formatLocalTime(typeof log.end === 'number' ? log.end : parseInt(log.end)) : '';

    alertLogText += `\`\`\`
告警对象：${log.target || ''}
告警类型：${log.type || ''}
告警描述：${(log.description || '').replace(/\n/g, ' ')}
开始时间：${startStr}
结束时间：${endStr}
主机：${log.hostname || ''}
\`\`\`
`;
  }

  return template.generateHciAlertTemplate({
    isBlocking,
    hciVersionInfo,
    arch: '未知',
    scpVersionInfo: '不涉及',
    envIpInfo: buildEnvIpInfoWithSsh(primaryLog.hostname, sshInfo),
    problemCount,
    problemTimes,
    alertType: primaryLog.type || '',
    targetSet: targetList,
    alertLogText,
    problemPhenomenon: `${primaryLog.target || ''}出现${primaryLog.type || ''}：${primaryLog.description || ''}`,
    expectedPhenomenon: `${primaryLog.target || ''}不应该出现该告警`
  });
}

async function generateScpUlogTemplate(logs, primaryLog, scpVersionInfo = 'SSH获取版本信息', sshInfo = null, ip = '') {
  const timestamps = [];
  const targets = new Set();

  for (const log of logs) {
    if (log.begin_time) {
      const ts = new Date(log.begin_time).getTime() / 1000;
      if (!isNaN(ts)) timestamps.push(ts);
    }
    if (log.object_name) targets.add(log.object_name);
  }

  const timeSet = new Set();
  for (const ts of timestamps) {
    timeSet.add(formatLocalTime(ts));
  }

  const problemTimes = Array.from(timeSet).sort().slice(0, 10).join('\n');
  const problemCount = logs.length;
  const targetList = Array.from(targets).sort().join('\n');

  // 操作日志文本（Markdown 表格，每条日志一行；原有字段中文列名，新增字段英文原字段名）
  const stateMap = { 'failure': '失败', 'finish': '完成' };
  const tableHeader = '| 序号 | 状态 | 行为 | 对象 | 对象类型 | 开始时间 | 结束时间 | 用户 | 操作人 | 资源池 | 描述 | 错误码 | trace_id | user_ip | object_id | root_logid | oplog_task_id |';
  const tableSep = '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';

  // 表格单元格内容转义：| -> \|，换行/多空白 -> 单空格
  const escCell = (v) => {
    if (v === null || v === undefined) return '';
    return String(v).replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
  };

  const tableRows = [];
  for (let i = 0; i < Math.min(5, logs.length); i++) {
    const log = logs[i];
    const startStr = log.begin_time || '';
    const endStr = log.end_time || '';
    tableRows.push(`| ${i + 1} | ${escCell(stateMap[log.state] || log.state)} | ${escCell(log.action)} | ${escCell(log.object_name)} | ${escCell(log.object_type)} | ${escCell(startStr)} | ${escCell(endStr)} | ${escCell(log.project_name)} | ${escCell(log.user_name)} | ${escCell(log.az_name)} | ${escCell(log.description)} | ${escCell(log.error_code)} | ${escCell(log.trace_id)} | ${escCell(log.user_ip)} | ${escCell(log.object_id)} | ${escCell(log.root_logid)} | ${escCell(log.oplog_task_id)} |`);
  }

  let opLogText = `${tableHeader}\n${tableSep}`;
  if (tableRows.length > 0) {
    opLogText += '\n' + tableRows.join('\n');
  }

  const hciVersionInfo = await buildHciVersionInfo(logs, primaryLog);

  return template.generateScpUlogTemplate({
    isBlocking: '否',
    problemPhenomenon: `${primaryLog.action || ''}失败：${primaryLog.description || ''}`,
    problemCount,
    problemTimes,
    action: primaryLog.action || '',
    objectNameInfo: targetList,
    logUuid: primaryLog.log_uuid || '',
    expectedPhenomenon: `${primaryLog.action || ''}应该要成功，除非是环境或工具问题`,
    opLogText,
    scpVersionInfo,
    hciVersionInfo,
    envIpInfo: buildEnvIpInfoWithSsh(ip, sshInfo)
  });
}

async function generateScpAlertTemplate(logs, primaryLog, scpVersionInfo = 'SSH获取版本信息', sshInfo = null, ip = '') {
  const timestamps = [];

  for (const log of logs) {
    if (log.begin_time) {
      const ts = new Date(log.begin_time).getTime() / 1000;
      if (!isNaN(ts)) timestamps.push(ts);
    }
  }

  const timeSet = new Set();
  for (const ts of timestamps) {
    timeSet.add(formatLocalTime(ts));
  }

  const problemTimes = Array.from(timeSet).sort().slice(0, 10).join('\n');
  const problemCount = logs.length;

  // 清理HTML标签
  const description = (primaryLog.description || '').replace(/<[^>]+>/g, '');

  // 告警详情文本：每条告警包含完整字段，对齐 scene_alert.md 的 {alert_logs}
  const alertLogText = logs.slice(0, 5).map(log => {
    return `告警名称：${log.alarm_name || '-'}\n告警级别：${log.severity_level || '-'}\n状态：${log.status || '-'}\n对象类型：${log.object_type || '-'}\n对象名称：${log.object_name || '-'}\n分组：${log.group || '-'}\n指标：${log.metric_fqn || '-'}\n描述：${(log.description || '').replace(/<[^>]+>/g, '')}`;
  }).join('\n\n');

  return template.generateScpAlertTemplate({
    isBlocking: '否',
    problemPhenomenon: `${primaryLog.object_type || ''}出现${primaryLog.object_type || ''}：\n${description}`,
    problemCount,
    problemTimes,
    objectType: primaryLog.object_type || '',
    objectName: primaryLog.object_name || '',
    expectedPhenomenon: `${primaryLog.object_type || ''}不应该出现该告警`,
    alertLogText,
    scpVersionInfo,
    hciVersionInfo: await buildHciVersionInfo(logs, primaryLog),
    envIpInfo: buildEnvIpInfoWithSsh(ip, sshInfo)
  });
}

module.exports = {
  processHciUlog,
  processHciAlert,
  processScpUlog,
  processScpAlert,
  generateHciUlogTemplate,
  generateHciAlertTemplate,
  generateScpUlogTemplate,
  generateScpAlertTemplate
};
