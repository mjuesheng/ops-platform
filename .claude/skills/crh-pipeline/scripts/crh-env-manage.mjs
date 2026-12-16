#!/usr/bin/env node
/**
 * crh-env-manage.mjs — 直接操作 CRH 的环境管理脚本（不经过 dfx-ops-console）
 *
 * 目标：保证"每个环境只跑被分配的流水线"（环境独占）。
 * 能力拆分为五个子命令：
 *   index   反向索引：扫描某产品/版本/路径下的流水线，找出所有引用指定环境的流水线
 *   add     为指定流水线添加环境：按"每 X 小时跑一次"生成 24/X 条定时任务并挂到该环境
 *   remove  从指定流水线移除环境：定时任务删/减 + 构建参数 env_version 去掉 + 删空禁用
 *   ensure  组合：index 找到所有引用该环境的流水线 → 非目标流水线 remove → 目标流水线 add
 *   builds  查看流水线构建历史：history 列表 + group overview 取 build_id（只读，不改数据）
 *
 * 认证：读取仓库 config/crh.yaml（authorization / ipd_token / user_id）。
 * 配置路径可用环境变量 CRH_CONFIG 覆盖。
 *
 * 用法：
 *   node crh-env-manage.mjs index   --product HCI --versions 6.12.0 --path 官方/21-稳定性 [--env 10.x.x.x] [--limit N] [--json out.json]
 *   node crh-env-manage.mjs add     --pipeline <hexId> --env 198.51.100.13,198.51.100.14 --every 6 [--start HH:MM] [--dry-run]
 *   node crh-env-manage.mjs remove  --pipeline <hexId> --env 198.51.100.13 [--dry-run]
 *   node crh-env-manage.mjs ensure  --product HCI --versions 6.12.0,7.0.0 --path 官方/21-稳定性 --env 198.51.100.13 --pipeline <targetHexId> --every 6 [--dry-run]
 *   node crh-env-manage.mjs builds  --pipeline <hexId|数字号> [--days 3] [--limit N] [--json out.json]
 *   node crh-env-manage.mjs builds  --pipeline <hexId|数字号> --log [--tail 200] [--status fail]  查看最近失败构建的日志
 *   node crh-env-manage.mjs buildlog <build_id> [--tail N] [--save out.txt]  按 build_id 直接拉构建日志(Jenkins Console)
 *   node crh-env-manage.mjs run <hexId|数字号> [--catelog X] [--case-branch B] [--tlx-branch B] [--case-filter F] [--arch A] [--dry-run]  手动触发流水线
 */
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'example.internal';
const DEFAULT_REPO_URL = 'https://example.internal/vtt/ftd/testclaw-hci.git';
const DEFAULT_REPO_BRANCH = 'master';

// ---------- 配置加载 ----------
function loadCrhConfig() {
  const envPath = process.env.CRH_CONFIG;
  if (envPath && fs.existsSync(envPath)) return JSON.parse(fs.readFileSync(envPath, 'utf-8')).crh || JSON.parse(fs.readFileSync(envPath, 'utf-8'));
  // 从脚本目录向上找仓库根 config/crh.yaml
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    const yaml = path.join(dir, 'config', 'crh.yaml');
    if (fs.existsSync(yaml)) return parseSimpleYaml(fs.readFileSync(yaml, 'utf-8'));
    dir = path.dirname(dir);
  }
  throw new Error('找不到 config/crh.yaml（或设置 CRH_CONFIG 指定 JSON/文件路径）');
}

function parseSimpleYaml(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*?)\s*$/);
    if (m && m[2] !== '' && !m[2].startsWith('#')) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
  return out;
}

// ---------- CRH HTTP ----------
function crhRequest(httpPath, method = 'GET', body = null) {
  const cfg = loadCrhConfig();
  const headers = {
    'Content-Type': 'application/json',
    'Accept': '*/*',
    'Authorization': cfg.authorization || '',
    'ipd_token': cfg.ipd_token || '',
  };
  if (cfg.user_id) headers['user-id'] = String(cfg.user_id);
  return new Promise((resolve) => {
    const req = https.request({
      hostname: BASE,
      path: httpPath,
      method,
      headers,
      rejectUnauthorized: false,
    }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d));
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(s); } catch { /* parse error */ }
        resolve({ status: res.statusCode, data });
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error('timeout')));
    req.on('error', () => resolve({ status: 0, data: null }));
    if (body !== null) req.write(JSON.stringify(body));
    req.end();
  });
}

async function getConfig(hexId, edit = false) {
  const r = await crhRequest(`/kong/ci_man/v1/tlx/pipeline/${hexId}/config?edit=${edit ? 'true' : 'false'}`);
  if (r.status === 200 && r.data?.code === 200 && r.data?.success) return r.data.data;
  throw new Error(`获取配置失败(${edit ? 'edit=true' : 'edit=false'}): ${r.data?.message || 'HTTP ' + r.status}`);
}

async function savePipeline(editConfig, hexId) {
  const body = { id: editConfig.id || hexId, pipeline_config: editConfig, save_type: 'save' };
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await crhRequest('/kong/ci_man/v1/tlx/pipeline/save', 'POST', body);
    last = r;
    if (r.status === 200 && r.data?.code === 200) return r.data;
    const msg = r.data?.message || '';
    // 瞬时千流错误可重试；永久错误直接失败
    if (/千流CI接口失败|请稍后重试/.test(msg) && !/流水线被禁用|被删除|权限/.test(msg) && attempt < 3) {
      await new Promise((res) => setTimeout(res, 400 * attempt));
      continue;
    }
    break;
  }
  throw new Error(`保存失败: ${last?.data?.message || 'HTTP ' + last?.status}`);
}

async function cancelLock(hexId) {
  await crhRequest('/kong/ci_man/v1/tlx/pipeline/save', 'POST', { id: hexId, save_type: 'cancel' });
}

async function setActive(numericId, isActive) {
  const r = await crhRequest('/kong/ci_man/v1/api/cicd/pipelines/active', 'POST', { pipeline_id: numericId, is_active: isActive });
  if (r.status === 200 && r.data?.code === 200) return r.data;
  throw new Error(`启禁用失败: ${r.data?.message || 'HTTP ' + r.status}`);
}

async function timedTaskRequest(hexId, pipelineType, method, taskId, body) {
  let p;
  if (method === 'DELETE') p = `/kong/ci_man/v1/tlx/pipeline/${hexId}/timed_task?timed_task_id=${taskId}&type=${pipelineType}`;
  else p = `/kong/ci_man/v1/tlx/pipeline/${hexId}/timed_task?type=${pipelineType}`;
  const r = await crhRequest(p, method, body);
  if (r.status === 200 && r.data?.success) return r.data;
  throw new Error(`timed_task ${method} 失败: ${r.data?.message || 'HTTP ' + r.status}`);
}

// ---------- 辅助 ----------
function splitIps(str) {
  return String(str || '').trim().split(/[\s,]+/).filter(Boolean);
}

function taskEnv(t) {
  const v = (t.variables || []).find((x) => x.name === 'ENV_VERSION');
  return v ? String(v.value || '').trim() : '';
}

function timeStr(t) {
  return t?.trigger_datetime?.trigger_time || t?.trigger_time || '';
}

function hhmm(h, m = 0, s = 0) {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 按"每 X 小时一次"为 N 个环境生成定时任务时间（复用 dfx-ops-console 场景定时任务的错峰算法）。
 *
 * 策略（与 Web_UI/pages/test-suite.js cycleSlotsForEnv 对齐）：
 *  - 所有环境共享同一基准时间点序列（start 起每 X 小时，共 24/X 个槽位）
 *  - 同一条流水线多环境用「秒位偏移」区分：第 envIdx 环境 = 基准秒 + envIdx（%60）
 *  - 因槽位间隔是小时级（≥1h），秒偏移 <60 不会跨到下一槽，CRH 流水线内 trigger_time 保持唯一
 *  - occupied 为流水线已有任务的 trigger_time：新槽位若撞已被占用则秒位继续 +1 找空位
 *
 * 例：start=01:00:00、X=6、3 个环境 →
 *   env1: 01:00:00 / 07:00:00 / 13:00:00 / 19:00:00
 *   env2: 01:00:01 / 07:00:01 / 13:00:01 / 19:00:01
 *   env3: 01:00:02 / 07:00:02 / 13:00:02 / 19:00:02
 */
function computeSlots(envs, X, start = null, occupied = []) {
  if (!Number.isInteger(X) || X < 1) throw new Error(`--every 必须是正整数小时，得到 ${X}`);
  if (24 % X !== 0) throw new Error(`--every ${X} 小时不能整除 24（需为 24 的约数：1/2/3/4/6/8/12/24）`);
  const N = 24 / X; // 每个环境每天 N 个槽位
  let baseH = 0, baseM = 0, baseS = 0;
  if (start) {
    const m = String(start).match(/^(\d{1,2})(?::(\d{1,2}))?(?::(\d{1,2}))?/);
    if (!m) throw new Error(`--start 格式应为 HH:MM 或 HH:MM:SS，得到 ${start}`);
    baseH = Number(m[1]) % 24; baseM = Number(m[2] || 0) % 60; baseS = Number(m[3] || 0) % 60;
  } else {
    const now = new Date();
    baseH = (now.getHours() + 1) % 24; // 下一整点起算
  }
  // 基准槽位小时（分钟/秒统一由秒偏移控制，这里只算"小时"序列）
  const baseHours = [];
  for (let k = 0; k < N; k++) baseHours.push((baseH + k * X) % 24);
  const used = new Set(occupied || []);
  const slots = {};
  envs.forEach((env, envIdx) => {
    const list = [];
    for (const h of baseHours) {
      // 同分钟位用秒区分；若该秒已被占（含流水线既有任务），秒位继续 +1 直到找到空位
      let sec = (baseS + envIdx) % 60;
      let attempts = 0;
      while (used.has(hhmm(h, baseM, sec)) && attempts < 60) {
        sec = (sec + 1) % 60; attempts++;
      }
      if (used.has(hhmm(h, baseM, sec))) {
        throw new Error(`无法分配空闲时间槽：基准 ${hhmm(h, baseM, 0)} 的 60 个秒位均被占用`);
      }
      used.add(hhmm(h, baseM, sec));
      list.push(hhmm(h, baseM, sec));
    }
    slots[env] = list;
  });
  return slots;
}

function buildTaskBody(numericId, baseTask, env, triggerTime) {
  const branch = baseTask?.branch || DEFAULT_REPO_BRANCH;
  const repoUrl = baseTask?.repo_url || DEFAULT_REPO_URL;
  return {
    pipeline_id: numericId,
    branch,
    is_active: true,
    repo_url: repoUrl,
    tag: env,
    trigger_datetime: { trigger_date: [0, 1, 2, 3, 4, 5, 6], trigger_time: triggerTime },
    trigger_datetime_type: 'week',
    deleted: false,
    variables: [
      { name: 'ENV_VERSION', value: env },
      { name: 'custom_tag', value: env },
    ],
  };
}

function tasksSame(a, b) {
  return JSON.stringify({ t: timeStr(a), tag: a?.tag, vars: (a?.variables || []).map((v) => [v.name, v.value]) }) ===
         JSON.stringify({ t: timeStr(b), tag: b?.tag, vars: (b?.variables || []).map((v) => [v.name, v.value]) });
}

/**
 * 同步定时任务到 CRH（diff 模式，与平台 syncTimedTasksToCrh 同思路）：
 * 旧有新无 → DELETE；有旧有新 → PUT；新无旧有 → POST。
 * 复用已有任务 id，避免"全删全加"触发 CRH 报错。
 */
async function syncTimedTasks(hexId, editConfig, oldTasks, newTasks) {
  const numericId = editConfig.pipeline_id;
  const pipelineType = editConfig.type || 'official';
  const oldMap = {};
  for (const t of oldTasks || []) if (t.id) oldMap[Number(t.id)] = t;
  const newIds = new Set((newTasks || []).filter((t) => t.id).map((t) => Number(t.id)));
  const details = { deleted: 0, updated: 0, added: 0 };

  // 1. 删除
  for (const [id, t] of Object.entries(oldMap)) {
    if (!newIds.has(Number(id))) {
      await timedTaskRequest(hexId, pipelineType, 'DELETE', Number(id), null);
      details.deleted++;
      console.log(`    [删除] 定时任务 id=${id} 时间=${timeStr(t)}`);
    }
  }
  // 2. 新增/修改
  for (const nt of newTasks || []) {
    const body = buildTaskBody(numericId, nt, nt.tag, timeStr(nt));
    if (nt.id && oldMap[Number(nt.id)]) {
      const old = oldMap[Number(nt.id)];
      if (tasksSame(old, nt)) continue; // 未变，跳过
      body.id = Number(nt.id);
      await timedTaskRequest(hexId, pipelineType, 'PUT', null, body);
      details.updated++;
      console.log(`    [修改] 定时任务 id=${nt.id} 时间=${timeStr(nt)}`);
    } else {
      await timedTaskRequest(hexId, pipelineType, 'POST', null, body);
      details.added++;
      console.log(`    [新增] 定时任务 时间=${timeStr(nt)} env=${nt.tag}`);
    }
  }
  return details;
}

// ---------- 能力 0：反向索引 ----------
async function listPipelines(product, version, page, limit) {
  // 注意：缺少 refresh=true / type=official 时 CRH 返回空 data；响应结构是 data.data（无 count 字段，以返回条数判断分页终止）
  const q = `page=${page}&limit=${limit}&product=${encodeURIComponent(product)}&version=${encodeURIComponent(version)}&tlx=&tester=&type=official&name=&is_active=&sort_by=name&order=desc&refresh=true`;
  const r = await crhRequest(`/kong/ci_man/v1/tlx/pipelines/list?${q}`);
  const data = r.status === 200 ? r.data?.data?.data : undefined;
  if (!Array.isArray(data)) return { list: [], count: 0, hasMore: false };
  return { list: data, count: data.length, hasMore: data.length >= limit };
}

async function scanPipelines(product, version, pathPrefix) {
  const rows = [];
  const limit = 200;
  for (let page = 1; ; page++) {
    const { list, hasMore } = await listPipelines(product, version, page, limit);
    const filtered = pathPrefix ? list.filter((x) => String(x.path || '').startsWith(pathPrefix)) : list;
    rows.push(...filtered);
    if (!hasMore || list.length === 0) break;
  }
  return rows;
}

async function indexEnvRefs(product, versions, pathPrefix, targetEnv, jsonOut, maxScan) {
  const refs = {}; // env -> [{pipelineName, ver, path, src, detail}]
  const addRef = (env, info) => {
    if (targetEnv && env !== targetEnv) return;
    if (!refs[env]) refs[env] = [];
    refs[env].push(info);
  };
  for (const version of versions) {
    console.log(`扫描 ${product}/${version}${pathPrefix ? ' ' + pathPrefix : ''} ...`);
    const rows = await scanPipelines(product, version, pathPrefix);
    const batch = maxScan ? rows.slice(0, maxScan) : rows;
    console.log(`  ${batch.length} 条流水线，逐条拉 config 提取环境引用 ...`);
    const concurrency = 12;
    let done = 0;
    for (let i = 0; i < batch.length; i += concurrency) {
      const chunk = batch.slice(i, i + concurrency);
      const results = await Promise.all(chunk.map((row) => getConfig(row.id, false).catch(() => null)));
      results.forEach((cfg, ci) => {
        const row = chunk[ci];
        done++;
        if (!cfg) return;
        // 构建参数 env_version
        for (const ip of splitIps(cfg.build_info?.env_version)) addRef(ip, { name: row.name, ver: version, path: row.path, src: '构建参数.env_version', detail: cfg.build_info?.env_version });
        // 定时任务 ENV_VERSION
        for (const t of Array.isArray(cfg.timed_tasks) ? cfg.timed_tasks : []) {
          for (const ip of splitIps(taskEnv(t))) addRef(ip, { name: row.name, ver: version, path: row.path, src: `定时任务(${timeStr(t)})`, detail: `${t.tag || ''}` });
        }
      });
    }
  }
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(refs, null, 1), 'utf-8');
  if (!targetEnv) console.log(`\n共发现 ${Object.keys(refs).length} 个环境被引用`);
  for (const [env, list] of Object.entries(refs)) {
    console.log(`\n===== ${env} ：${list.length} 条引用 =====`);
    list.forEach((r) => console.log(`  [${r.ver}] ${r.name} (${r.path})  来源=${r.src} ${r.detail ? '值=' + r.detail : ''}`));
  }
  console.log(jsonOut ? `\n索引已保存: ${jsonOut}` : '');
}

// ---------- 能力 2：remove ----------
/**
 * 从流水线移除环境：
 *  - 定时任务：ENV_VERSION 只有该环境 → 整条删除；ENV_VERSION 多环境 → 只去掉该 IP
 *              定时任务无 ENV_VERSION（走构建参数）→ 不动任务，只改构建参数
 *  - 构建参数 env_version：始终去掉该 IP（双删）
 *  - 删空兜底：移除后流水线既无构建参数环境、定时任务也无任何 ENV_VERSION → 禁用流水线
 */
async function removeEnvFromPipeline(hexId, envs, dryRun) {
  const cfg = await getConfig(hexId, false);
  try {
    const removeSet = new Set(envs);
    const oldTasks = Array.isArray(cfg.timed_tasks) ? cfg.timed_tasks : [];
    const newTasks = [];
    let removedTasks = 0;

    for (const t of oldTasks) {
      const ev = taskEnv(t);
      const ips = splitIps(ev);
      const removed = ips.filter((ip) => removeSet.has(ip));
      if (removed.length === 0) { newTasks.push(t); continue; }
      const kept = ips.filter((ip) => !removeSet.has(ip));
      if (kept.length === 0) {
        removedTasks++;
        console.log(`    [计划删除] 定时任务 id=${t.id} 时间=${timeStr(t)} env=${ev}`);
      } else {
        const nt = { ...t, variables: (t.variables || []).map((v) => v.name === 'ENV_VERSION' ? { ...v, value: kept.join(' ') } : v) };
        newTasks.push(nt);
        console.log(`    [计划减环境] 定时任务 id=${t.id} 时间=${timeStr(t)} env=${ev} -> ${kept.join(' ')}`);
      }
    }

    // 构建参数 env_version 双删
    const curBuild = cfg.build_info?.env_version || '';
    const newBuildIps = splitIps(curBuild).filter((ip) => !removeSet.has(ip));
    if (splitIps(curBuild).length !== newBuildIps.length) {
      console.log(`    [计划改构建参数] env_version "${curBuild}" -> "${newBuildIps.join(' ')}"`);
    }

    // 删空兜底：构建参数为空 && 定时任务无任何 ENV_VERSION → 禁用
    let remainingEnv = splitIps(newBuildIps.join(' '));
    for (const t of newTasks) remainingEnv = remainingEnv.concat(splitIps(taskEnv(t)));
    const allEmpty = remainingEnv.length === 0;
    if (allEmpty) console.log(`    [计划禁用] 移除后流水线不再指定任何环境，将禁用流水线`);

    if (dryRun) {
      console.log('    [dry-run] 以上为将要执行的操作（未实际修改）');
      return { dryRun: true };
    }

    const editConfig = await getConfig(hexId, true); // 占编辑锁
    try {
    // 执行：先同步定时任务，改构建参数，save 持久化，释放锁
    const details = await syncTimedTasks(hexId, editConfig, oldTasks, newTasks);
    if (splitIps(curBuild).length !== newBuildIps.length) {
      editConfig.build_info = editConfig.build_info || {};
      editConfig.build_info.env_version = newBuildIps.join(' ');
    }
    await savePipeline(editConfig, hexId);
    if (allEmpty) {
      await setActive(editConfig.pipeline_id, false);
      console.log(`  已禁用流水线（无剩余环境可跑）`);
    }
    console.log(`  移除完成: 删任务${details.deleted}/任务减环境${details.updated}/新任务${details.added}${removedTasks ? '（含整条删除' + removedTasks + '条）' : ''}`);
    } finally {
      await cancelLock(hexId);
    }
  } catch (e) {
    console.error(`发生错误: ${e.message}`);
    process.exitCode = 1;
  }
}

// ---------- 能力 1：add ----------
/**
 * 为流水线添加环境（统一走定时任务，目标是不再依赖构建参数 env_version）：
 *  1. 每环境生成 24/X 条"每 X 小时"定时任务（时间错开保证全局唯一）
 *  2. 对账现有任务：同环境旧任务复用 id 更新时间（处理"改周期/重复添加"），多删补
 *  3. 构建参数里去掉这些环境（统一定时任务驱动），其余环境不动
 */
async function addEnvToPipeline(hexId, envs, X, start, dryRun) {
  const cfg = await getConfig(hexId, false);
  try {
    const oldTasks = Array.isArray(cfg.timed_tasks) ? cfg.timed_tasks : [];
    // 新环境排槽避开流水线现有任务的 trigger_time（同一流水线多环境/多批次共用不撞车）
    const slots = computeSlots(envs, X, start, oldTasks.map((t) => timeStr(t)).filter(Boolean));
    // 目标环境名下现有任务（含多环境任务里含目标 IP 的），其余原样保留
    const envSet = new Set(envs);
    const desiredNew = []; // 替换目标环境任务后的完整新任务列表
    const kept = [];
    for (const t of oldTasks) {
      const ev = splitIps(taskEnv(t));
      if (!ev.some((ip) => envSet.has(ip))) kept.push(t);
    }
    desiredNew.push(...kept);

    for (const env of envs) {
      // 该环境现有任务：排序后与目标时间一对一对账（复用 id）
      const envOld = oldTasks.filter((t) => splitIps(taskEnv(t)).includes(env)).sort((a, b) => timeStr(a).localeCompare(timeStr(b)));
      const target = slots[env].sort();
      const paired = [];
      for (let i = 0; i < target.length; i++) {
        const base = i < envOld.length ? envOld[i] : { branch: cfg.branch, repo_url: cfg.repo_url };
        paired.push({ ...base, id: base.id ?? null, tag: env, trigger_datetime: { trigger_date: [0, 1, 2, 3, 4, 5, 6], trigger_time: target[i] }, variables: [{ name: 'ENV_VERSION', value: env }, { name: 'custom_tag', value: env }] });
      }
      envOld.slice(target.length).forEach((t) => console.log(`    [计划删除多余] 定时任务 id=${t.id} 时间=${timeStr(t)}`));
      desiredNew.push(...paired);
      console.log(`    [计划] 环境 ${env}：${X}h 一次，共 ${target.length} 条 @ ${target.join(' ')}`);
    }

    // 构建参数去掉这些环境（统一定时任务驱动）；仅去掉目标环境，其余不动
    const curBuild = cfg.build_info?.env_version || '';
    const newBuildIps = splitIps(curBuild).filter((ip) => !envSet.has(ip));
    if (splitIps(curBuild).length !== newBuildIps.length) {
      console.log(`    [计划改构建参数] env_version "${curBuild}" -> "${newBuildIps.join(' ')}"`);
    }

    // 校验 trigger_time 全局唯一（CRH 硬约束）
    const seen = new Set();
    for (const t of desiredNew) {
      const tt = timeStr(t);
      if (seen.has(tt)) throw new Error(`trigger_time 重复: ${tt}，请调整 --start 或环境分组`);
      seen.add(tt);
    }

    if (dryRun) {
      console.log('    [dry-run] 以上为将要执行的操作（未实际修改）');
      return { dryRun: true };
    }

    const editConfig = await getConfig(hexId, true); // 占编辑锁
    try {
      const details = await syncTimedTasks(hexId, editConfig, oldTasks, desiredNew);
      if (splitIps(curBuild).length !== newBuildIps.length) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.env_version = newBuildIps.join(' ');
      }
      await savePipeline(editConfig, hexId);
      console.log(`  添加完成: 新任务${details.added}/更新${details.updated}/删除${details.deleted}`);
    } finally {
      await cancelLock(hexId);
    }
  } catch (e) {
    console.error(`发生错误: ${e.message}`);
    process.exitCode = 1;
  }
}

// ---------- 能力 3：ensure ----------
async function ensureEnvExclusive(product, versions, pathPrefix, env, targetHexId, X, dryRun) {
  console.log(`== 环境独占流程：保证 ${env} 只跑流水线 ${targetHexId} ==`);
  const refs = {};
  for (const version of versions) {
    const rows = await scanPipelines(product, version, pathPrefix);
    const concurrency = 12;
    for (let i = 0; i < rows.length; i += concurrency) {
      const chunk = rows.slice(i, i + concurrency);
      const results = await Promise.all(chunk.map((row) => getConfig(row.id, false).catch(() => null)));
      results.forEach((cfg, ci) => {
        const row = chunk[ci];
        if (!cfg) return;
        const hit = splitIps(cfg.build_info?.env_version).includes(env) ||
          (Array.isArray(cfg.timed_tasks) ? cfg.timed_tasks : []).some((t) => splitIps(taskEnv(t)).includes(env));
        if (hit) refs[row.id] = { name: row.name, ver: version, path: row.path };
      });
    }
  }
  const offenders = Object.keys(refs).filter((id) => id !== targetHexId);
  if (offenders.length === 0) {
    console.log(`  未发现其它流水线引用 ${env}，只需对目标流水线 add`);
  } else {
    console.log(`  以下 ${offenders.length} 条流水线也引用了 ${env}，先移除:`);
    for (const id of offenders) console.log(`    - ${id} ${refs[id].name}`);
    for (const id of offenders) {
      console.log(`\n  [移除] ${refs[id].name} (${id})`);
      await removeEnvFromPipeline(id, [env], dryRun);
    }
  }
  console.log(`\n  [添加/对账] 目标流水线 ${targetHexId}`);
  await addEnvToPipeline(targetHexId, [env], X, null, dryRun);
}

// ---------- 能力 4：查看构建任务 ----------
/**
 * 查看流水线的构建历史（只读，不改数据；接口复用 dfx-ops-console 构建同步的 CRH 侧实现）。
 *
 * 接口：
 *   1. GET /kong/ci_man/v1/tlx/{数字pipeline_id}/history?page=N&limit=20
 *      → 构建历史列表（按时间倒序），data 为数组；无记录时 code 非 0 且 message 含 "ObjectId"
 *      每条 build 字段：group_id / created_at(或start_time) / update_time(或end_time)
 *      / last_cost_seconds(中文时长或秒数) / last_status(或status) / pipeline_id
 *   2. GET /kong/build_man/v1/task/group/{groupId}/overview?taskGroupId={groupId}&owner=&related_to_me=false&name=
 *      → data.placeholder_task_efficiency[0].tasks[0].build_id（构建报告 id）；403 = 无权限
 *   3. 构建报告页：https://example.internal/#/ares/test-manage/test-task/report/case-report/?id={build_id}
 */

/** 把传入标识解析为 {hexId, numericId, name}；兼容 hex 或数字号 */
async function resolvePipeline(hexOrNum) {
  if (/^[0-9a-f]{24}$/i.test(String(hexOrNum))) {
    const cfg = await getConfig(hexOrNum, false);
    return { hexId: hexOrNum, numericId: cfg.pipeline_id, name: cfg.name || hexOrNum };
  }
  // 数字号 → 遍历 HCI 各版本反查 hex（列表接口必需 version；基线/FC 多在 6.12.0，优先）
  for (const ver of ['6.12.0', '6.11.3', '7.0.0']) {
    const r = await crhRequest(`/kong/ci_man/v1/tlx/pipelines/list?page=1&limit=500&product=HCI&version=${ver}&tlx=&tester=&type=official&name=&is_active=&sort_by=name&order=desc&refresh=true`);
    const rows = r.data?.data?.data || [];
    const hit = rows.find((p) => Number(p.pipeline_id) === Number(hexOrNum) || p.pipeline_num === Number(hexOrNum));
    if (hit) return { hexId: hit.id, numericId: Number(hexOrNum), name: hit.name, ver };
  }
  return { hexId: null, numericId: Number(hexOrNum), name: String(hexOrNum) };
}

/** 解析 created_at / start_time：可能是秒级时间戳或 ISO 字符串 */
function parseBuildTime(v) {
  if (!v) return null;
  const num = Number(v);
  if (Number.isFinite(num) && num > 1e9) return new Date(num * 1000);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 解析中文时长（"3小时30分钟10秒"）或纯秒数 → 人类可读字符串 */
function formatDuration(dur) {
  if (dur === undefined || dur === null || dur === '') return '';
  if (typeof dur === 'number') {
    const s = Math.round(dur);
    if (s < 60) return `${s}秒`;
    const m = Math.floor(s / 60);
    if (m < 60) return m % 60 === 0 ? `${m}分钟` : `${m}分钟${s % 60}秒`;
    const h = Math.floor(m / 60);
    const remMin = m % 60;
    const remSec = s % 60;
    if (remMin === 0 && remSec === 0) return `${h}小时`;
    return `${h}小时${remMin === 0 ? '' : remMin + '分钟'}${remSec === 0 ? '' : remSec + '秒'}`;
  }
  const str = String(dur).trim();
  const hours = (str.match(/(\d+)小时/) || [])[1];
  const minutes = (str.match(/(\d+)分钟/) || [])[1];
  const seconds = (str.match(/(\d+)秒/) || [])[1];
  if (hours || minutes || seconds) {
    const parts = [];
    if (hours) parts.push(hours + '小时');
    if (minutes) parts.push(minutes + '分钟');
    if (seconds) parts.push(seconds + '秒');
    return parts.join('');
  }
  return str;
}

const BUILD_STATUS_ZH = {
  waiting: '排队中', running: '运行中', building: '构建中',
  success: '成功', passed: '通过', failed: '失败', error: '异常',
  canceled: '已取消', cancelled: '已取消', timeout: '超时', aborted: '已中止',
};

/** 拉取流水线构建历史（窗口内；按时间倒序分页，到 cutoff 或页短即停） */
async function fetchBuildHistory(hexId, days, maxCount) {
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000);
  const builds = [];
  const PAGE_SIZE = 20;
  const MAX_PAGES = 50;
  let reachedCutoff = false;
  for (let page = 1; page <= MAX_PAGES && !reachedCutoff; page++) {
    const r = await crhRequest(`/kong/ci_man/v1/tlx/${hexId}/history?page=${page}&limit=${PAGE_SIZE}`);
    // history 的 data 直接是数组（如 data=[{...build}], data.data 不存在）
    let pageBuilds = Array.isArray(r.data?.data) ? r.data.data : (Array.isArray(r.data) ? r.data : []);
    if (!pageBuilds.length) break;
    for (const b of pageBuilds) {
      const created = parseBuildTime(b.created_at || b.start_time);
      if (created && created < cutoff) { reachedCutoff = true; break; }
      builds.push({ ...b, createdAt: created });
      if (maxCount && builds.length >= maxCount) { reachedCutoff = true; break; }
    }
    if (pageBuilds.length < PAGE_SIZE) break;
  }
  return builds;
}

/** group overview 取 build_id + 构建报告链接（403 记权限不足） */
async function enrichBuildId(build) {
  if (!build.group_id) return { ...build, buildId: null, reportUrl: null, note: '无 group_id' };
  const gid = encodeURIComponent(build.group_id);
  const r = await crhRequest(`/kong/build_man/v1/task/group/${gid}/overview?taskGroupId=${gid}&owner=&related_to_me=false&name=`);
  if (r.status === 403) return { ...build, buildId: null, reportUrl: null, note: '权限不足' };
  const gd = r.data?.data || {};
  const task = gd.placeholder_task_efficiency?.[0]?.tasks?.[0];
  const buildId = task?.build_id;
  if (!buildId) return { ...build, buildId: null, reportUrl: null, note: 'overview 无 build_id' };
  const reportUrl = `https://example.internal/#/ares/test-manage/test-task/report/case-report/?id=${buildId}`;
  return { ...build, buildId, reportUrl, note: '' };
}

async function showBuilds(hexOrNum, days, maxCount, jsonOut) {
  const p = await resolvePipeline(hexOrNum);
  if (!p.hexId) {
    console.log(`无法定位 hex id（数字号 ${hexOrNum} 未在 HCI 流水线列表中找到），已中止`);
    return;
  }
  console.log(`== 流水线 ${p.name} (pipeline_id=${p.numericId}) 最近 ${days} 天构建历史 ==`);
  const builds = await fetchBuildHistory(p.hexId, days, maxCount);
  if (!builds.length) {
    console.log('  无构建记录（窗口内没有，或该流水线从未构建）');
    if (jsonOut) fs.writeFileSync(jsonOut, '[]', 'utf-8');
    return;
  }
  // 并发生成 8，逐个补 build_id/报告链接
  const enriched = [];
  const concurrency = 8;
  for (let i = 0; i < builds.length; i += concurrency) {
    const chunk = builds.slice(i, i + concurrency);
    const results = await Promise.all(chunk.map((b) => enrichBuildId(b)));
    enriched.push(...results);
  }
  const table = [];
  enriched.forEach((b, idx) => {
    const time = b.createdAt ? b.createdAt.toLocaleString('zh-CN', { hour12: false }) : (b.start_time || b.created_at || '?');
    const rawStatus = b.last_status || b.status || '?';
    const status = BUILD_STATUS_ZH[rawStatus] || rawStatus;
    const dur = formatDuration(b.last_cost_seconds || b.duration);
    const line = `  ${idx + 1}. ${time}  [${status}]  ${dur ? '耗时=' + dur : ''}  build_id=${b.buildId || (b.note || '?')}`;
    table.push(line);
    if (b.reportUrl) table.push(`      报告: ${b.reportUrl}`);
  });
  console.log(`共 ${enriched.length} 条:`);
  console.log(table.join('\n'));
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(enriched, null, 1), 'utf-8');
}

// ---------- 能力 5：构建/用例日志拉取（三种失败场景判别） ----------
/**
 * 场景判别（判据是"有没有真实 build_id"，不是 progress；prepare_test_code 卡住但有 build_id 也能拉构建日志）：
 *   A. overview 无真实 build_id → 测试任务没创建成功，日志拉不了（分支/执行机/环境问题）
 *   B. 有 build_id 但无用例 → 准备/构建用例阶段失败 → 调 build_man get_build_log 拉构建日志看根因
 *   C. 有 build_id 且有用例（case_ids 非空）→ 直接看用例日志/失败原因
 */

/** 场景 A 检查：build 在 overview 里的任务是否创建成功（有真实 build_id） */
async function taskStageInfo(groupId) {
  const gid = encodeURIComponent(groupId);
  const r = await crhRequest(`/kong/build_man/v1/task/group/${gid}/overview?taskGroupId=${gid}&owner=&related_to_me=false&name=`);
  if (r.status === 403) return { ok: false, note: '权限不足 403' };
  const gd = r.data?.data || {};
  const task = gd.placeholder_task_efficiency?.[0]?.tasks?.[0];
  if (!task) return { ok: false, note: 'overview 无任务' };
  return {
    ok: true,
    task, gd,
    progress: task.progress,           // 如 prepare_test_code / collect_case / running / finished
    buildId: task.build_id,            // 真实 Jenkins build id，如 CRH_FUNC_TestClaw_New_38145
    buildResult: task.build_result,
    buildUrl: task.build_url,
    jenkinsUrl: task.jenkins_build_url || task.build_url,
    caseIds: gd.case_ids || [],
  };
}

/** 构建级日志（build_man get_build_log，有真实 build_id 就能拉，prepare_test_code 卡住也能拉） */
async function fetchBuildLog(buildId) {
  const p = `/kong/build_man/v1/task/get_build_log/${encodeURIComponent(buildId)}?start=0&limit=10485760`;
  const r = await crhRequest(p);
  const d = r.data?.data;
  const text = (d && typeof d.console_log === 'string') ? d.console_log : null;
  if (typeof text !== 'string') {
    return { ok: false, note: r.status + ': ' + (r.data?.message || '构建日志接口未返回 console_log'), text: '' };
  }
  return { ok: true, note: '', text, buildResult: d.build_result, taskStatus: d.task_status, count: d.count };
}

/** 剥 ANSI（含 Jenkins 的 \x1b[8m...\x1b[0m secret 隐藏块与颜色序列）→ 分行 */
function cleanConsole(text) {
  return String(text)
    .replace(/\u001b\[8m[^\u001b]*\u001b\[0m/g, '[secret]')
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''));
}

/** 从构建日志挑关键报错行（过滤无害噪音） */
function keyErrorLines(lines, max = 30) {
  const pat = /error|fail|exception|not ?found|no such|无法|不存在|失败|拒绝|denied|refused|timeout|checkout|下载依赖|distribution|exit code/i;
  return lines
    .filter((l) => l.trim() && pat.test(l))
    .filter((l) => !/google-analytics|Retrying request to|allure-results does not exists/.test(l))
    .slice(0, max);
}

/** 用例级日志（spy_man case/log）：需 build_id + case_id + case_uuid，返回全文 */
async function fetchCaseLog(buildId, caseId, caseUuid) {
  const p = `/kong/spy_man/data/case/log?build_id=${encodeURIComponent(buildId)}&case_id=${encodeURIComponent(caseId)}&case_uuid=${encodeURIComponent(caseUuid)}`;
  const r = await crhRequest(p);
  const content = r.data?.data;
  if (typeof content !== 'string') {
    return { ok: false, note: r.status + ': ' + (r.data?.message || '日志接口未返回文本'), text: '' };
  }
  return { ok: true, note: '', text: content };
}

/** 反查 build 的 case 列表（build_man group/cases），顺带拿 case_id/case_report_id/test_result */
async function fetchCaseList(buildId) {
  const body = {
    object_id: buildId,
    case_base_info: { id_list: [], layer_list: [], level_list: [], tag: [], x_feature: [] },
    type: 'features',
  };
  const r = await crhRequest('/kong/build_man/v1/task/group/cases', 'POST', body);
  const data = Array.isArray(r.data?.data) ? r.data.data : (Array.isArray(r.data) ? r.data : []);
  return { ok: Array.isArray(r.data?.data) || Array.isArray(r.data), cases: data, raw: r.data };
}

/** 打印日志文本尾部 N 行 */
function printLogTail(text, tailLines) {
  const lines = String(text).split('\n');
  console.log(`  日志 ${lines.length} 行${tailLines ? '（打印尾部 ' + tailLines + ' 行）' : ''}`);
  const start = tailLines ? Math.max(0, lines.length - tailLines) : 0;
  for (let i = start; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim()) console.log('    | ' + l.slice(0, 300));
  }
}

/** 场景 A：overview 无真实 build_id → 任务未创建成功，构建日志拉不了 */
async function diagnoseNoTask(hexId, info) {
  console.log(`  场景A: 无真实 build_id —— 测试任务未创建成功，构建日志拉取不了`);
  console.log(`    progress=${info.progress}, case_number=${info.gd?.placeholder_task_efficiency?.[0]?.case_number ?? 'null'}`);
  console.log(`    → 常见原因: testclaw_product_branch 分支未推送/不存在、执行机不可用、环境申请失败`);
  if (info.jenkinsUrl) console.log(`    Jenkins: ${info.jenkinsUrl}`);
}

/** 场景 C：任务创建成功且有用例 → 逐个失败用例拉日志看原因 */
async function diagnoseCases(hexId, info) {
  const { task } = info;
  const buildId = task.build_id;
  console.log(`  场景C: 任务创建成功, build_id=${buildId}, progress=${task.progress}, build_result=${task.build_result}`);
  if (info.jenkinsUrl) console.log(`    Jenkins: ${info.jenkinsUrl}`);
  const cl = await fetchCaseList(buildId);
  if (!cl.cases.length) {
    console.log(`    ⚠ 用例列表为空（code=${cl.raw?.code || '?'}）——任务虽创建但"构建用例"阶段失败 → 场景B`);
    return false; // 回到场景 B 处理
  }
  console.log(`    共 ${cl.cases.length} 个用例`);
  let failed = cl.cases.filter((c) => String(c.test_result || '').includes('fail') || (c.test_result_detail && String(c.test_result_detail).includes('fail')));
  if (!failed.length) failed = cl.cases.slice(0, 1);
  for (const c of failed.slice(0, 5)) {
    const caseId = c.case_id || c.id;
    const caseUuid = c.case_report_id || c.case_uuid || c.id;
    const name = (c.name || '').slice(0, 60);
    console.log(`\n    --- 用例 [${c.test_result || '?'}] ${name} (case_id=${caseId}) ---`);
    if (c.test_result_detail) console.log(`    结果摘要: ${String(c.test_result_detail).slice(0, 300)}`);
    const log = await fetchCaseLog(buildId, caseId, caseUuid);
    if (log.ok) printLogTail(log.text, 30);
    else console.log(`    日志拉取失败: ${log.note}`);
  }
  return true;
}

/** 场景 B：任务创建成功（有真实 build_id）但准备/构建用例失败 → 直接拉 build_man 构建日志看根因 */
async function diagnoseBuildLog(hexId, info, tailLines = 25) {
  const { task } = info;
  const buildId = task.build_id;
  console.log(`  场景B: 任务创建成功(build_id=${buildId}, progress=${task.progress}, build_result=${task.build_result})，准备/构建用例阶段失败`);
  const bl = await fetchBuildLog(buildId);
  if (!bl.ok) {
    console.log(`    构建日志拉取失败: ${bl.note}`);
    if (info.jenkinsUrl) console.log(`    Jenkins Console: ${info.jenkinsUrl}`);
    return;
  }
  console.log(`    构建日志已拉取（${bl.count ?? '?'} 段, status=${bl.taskStatus ?? 'finished'}）${info.jenkinsUrl ? '  ' + info.jenkinsUrl : ''}`);
  const lines = cleanConsole(bl.text);
  const keys = keyErrorLines(lines);
  if (keys.length) {
    console.log(`    关键报错行:`);
    for (const l of keys) console.log('      > ' + l.trim().slice(0, 260));
  }
  console.log(`    日志尾部 ${tailLines} 行:`);
  const start = Math.max(0, lines.length - tailLines);
  for (let i = start; i < lines.length; i++) if (lines[i].trim()) console.log('      | ' + lines[i].slice(0, 300));
}

/** 主入口：builds --log 对最近失败构建做三场景判别 */
async function showBuildLog(hexOrNum, days, tailLines, statusFilter) {
  const p = await resolvePipeline(hexOrNum);
  console.log(`== ${p.name} (pipeline_id=${p.numericId}) 最近 ${days} 天构建·日志判别 ==`);
  const builds = await fetchBuildHistory(p.hexId, days, 5);
  if (!builds.length) { console.log('  窗口内无构建'); return; }
  const candidates = statusFilter ? builds.filter((b) => (b.last_status || b.status) === statusFilter) : builds;
  if (!candidates.length) { console.log(`  无状态=${statusFilter} 的构建`); return; }
  const b = candidates[0];
  console.log(`>>> 检查构建 ${formatBuildTime(b)}  status=${b.last_status || b.status}  共 ${builds.length} 条`);
  if (!b.group_id) { await diagnoseNoTask(p.hexId, { progress: '?', gd: {}, jenkinsUrl: '' }); return; }
  const info = await taskStageInfo(b.group_id);
  if (!info.ok) {
    // 403 或 overview 无任务：视为"日志拉不到、任务未创建成功"
    console.log(`  任务信息获取失败: ${info.note}`);
    await diagnoseNoTask(p.hexId, { progress: '?', gd: {}, jenkinsUrl: '' });
    return;
  }
  // 判据：有真实 build_id 即任务已创建成功（prepare_test_code 卡住但有 build_id 也能拉构建日志）
  if (!info.buildId) {
    await diagnoseNoTask(p.hexId, info);           // 场景 A
    return;
  }
  const hasCases = Array.isArray(info.caseIds) && info.caseIds.length > 0;
  if (!hasCases) {
    await diagnoseBuildLog(p.hexId, info, tailLines); // 场景 B：准备/构建用例失败 → 构建日志
  } else {
    await diagnoseCases(p.hexId, info);            // 场景 C：有用例 → 逐个看用例失败原因
  }
}

/** 按 build_id 直接拉一条构建的 Jenkins Console 日志（不依赖三场景判别） */
async function showBuildLogById(buildId, tailLines, savePath, jsonOut) {
  console.log(`== 拉取构建日志: ${buildId} ==`);
  const bl = await fetchBuildLog(buildId);
  if (!bl.ok) { console.log(`  拉取失败: ${bl.note}`); return; }
  console.log(`  已拉取（${bl.count ?? '?'} 段, status=${bl.taskStatus ?? 'finished'}, build_result=${bl.buildResult ?? '?'}）`);
  const lines = cleanConsole(bl.text);
  const keys = keyErrorLines(lines);
  if (keys.length) {
    console.log(`  关键报错行:`);
    for (const l of keys) console.log('    > ' + l.trim().slice(0, 260));
  }
  console.log(`  日志尾部 ${tailLines} 行:`);
  const start = Math.max(0, lines.length - tailLines);
  for (let i = start; i < lines.length; i++) if (lines[i].trim()) console.log('    | ' + lines[i].slice(0, 300));
  if (savePath) { fs.writeFileSync(savePath, bl.text, 'utf-8'); console.log(`  全文已保存: ${savePath}`); }
  if (jsonOut) { fs.writeFileSync(jsonOut, JSON.stringify({ build_id: buildId, ...bl }, null, 1), 'utf-8'); console.log(`  结构化已保存: ${jsonOut}`); }
}

/** 手动触发流水线：POST /kong/ci_man/v1/api/cicd/pipelines/{pid}/start（body 结构来自网页抓包） */
async function runPipeline(hexOrNum, opts) {
  const { hexId, numericId, name } = await resolvePipeline(hexOrNum);
  if (!hexId) throw new Error(`找不到流水线: ${hexOrNum}`);
  const cfg = await getConfig(hexId, false);
  const vars = cfg.variables || [];
  const bi = cfg.build_info || {};
  const idOf = (n) => (vars.find((v) => v.name === n) || {}).id ?? null;
  const ARCH = { x86: 'x86_64', x86_64: 'x86_64', arm: 'aarch64', aarch64: 'aarch64' };
  const picks = [
    ['catelog', opts.catelog, bi.catalog],
    ['case_filter', opts.caseFilter, bi.case_filter || 'all'],
    ['case_branch', opts.caseBranch, bi.testclaw_product_branch],
    ['tlx_branch', opts.tlxBranch, bi.testclaw_branch],
    ['arch', opts.arch, ARCH[bi.cpu_type] || 'x86_64'],
  ];
  const variables = [];
  for (const [nm, ov, dv] of picks) {
    const val = ov || dv;
    if (val) variables.push({ name: nm, id: idOf(nm), value: String(val) });
  }
  const body = {
    git_url: opts.gitUrl || 'http://example.internal/test/vtt/ftd/devops/tlx.git',
    git_branch: opts.gitBranch || 'master',
    variables,
  };
  console.log(`== 触发流水线: ${name} (pid=${numericId} hex=${hexId}) ==`);
  console.log('请求体: ' + JSON.stringify(body));
  if (opts.dryRun) { console.log('(--dry-run，未真正提交)'); return; }
  const r = await crhRequest(`/kong/ci_man/v1/api/cicd/pipelines/${numericId}/start`, 'POST', body);
  const d = r.data;
  console.log(`返回 HTTP ${r.status}: ${typeof d === 'string' ? d : JSON.stringify(d)}`);
  if (d && d.success) console.log(`→ 已触发，任务/构建 id = ${d.data}`);
  else console.log(`→ 触发失败: ${(d && (d.message || d.error)) || 'HTTP ' + r.status}`);
}

function formatBuildTime(bb) {
  if (bb.createdAt) return bb.createdAt.toLocaleString('zh-CN', { hour12: false });
  return bb.created_at || bb.start_time || '?';
}

// ---------- CLI ----------
function parseArgs(argv) {
  const out = { flags: {}, list: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { out.flags[key] = next; i++; }
      else out.flags[key] = true;
    } else out.list.push(a);
  }
  return out;
}

function need(flags, k) {
  if (!flags[k]) throw new Error(`缺少参数 --${k}`);
  return flags[k];
}

(async () => {
  const { flags, list } = parseArgs(process.argv.slice(2));
  const cmd = list[0];
  try {
    if (cmd === 'index') {
      const product = flags.product || 'HCI';
      const versions = (flags.versions || '6.12.0').split(',').map((s) => s.trim()).filter(Boolean);
      const pathPrefix = flags.path !== undefined ? flags.path : '官方/21-稳定性';
      const maxScan = flags.limit ? Number(flags.limit) : null;
      await indexEnvRefs(product, versions, pathPrefix === '' ? null : pathPrefix, flags.env || null, flags.json || null, maxScan);
    } else if (cmd === 'add') {
      const hexId = need(flags, 'pipeline');
      const envs = need(flags, 'env').split(',').map((s) => s.trim()).filter(Boolean);
      const X = Number(flags.every || '6');
      await addEnvToPipeline(hexId, envs, X, flags.start || null, !!flags['dry-run']);
    } else if (cmd === 'remove') {
      const hexId = need(flags, 'pipeline');
      const envs = need(flags, 'env').split(',').map((s) => s.trim()).filter(Boolean);
      await removeEnvFromPipeline(hexId, envs, !!flags['dry-run']);
    } else if (cmd === 'ensure') {
      const product = flags.product || 'HCI';
      const versions = need(flags, 'versions').split(',').map((s) => s.trim()).filter(Boolean);
      const pathPrefix = flags.path !== undefined ? flags.path : '官方/21-稳定性';
      const env = need(flags, 'env');
      const targetHexId = need(flags, 'pipeline');
      const X = Number(flags.every || '6');
      await ensureEnvExclusive(product, versions, pathPrefix === '' ? null : pathPrefix, env, targetHexId, X, !!flags['dry-run']);
    } else if (cmd === 'builds') {
      const hexOrNum = need(flags, 'pipeline');
      const days = Number(flags.days || '3');
      const maxCount = flags.limit ? Number(flags.limit) : null;
      if (flags.log !== undefined) {
        const tail = flags.tail !== undefined && flags.tail !== '' ? Number(flags.tail) : 30;
        const status = flags.status || '';
        await showBuildLog(hexOrNum, days, tail, status);
      } else {
        await showBuilds(hexOrNum, days, maxCount, flags.json || null);
      }
    } else if (cmd === 'buildlog') {
      const buildId = flags.build || list[1];
      if (!buildId) throw new Error('缺少构建 id：buildlog <build_id> [--tail N] [--save 文件]');
      const tail = flags.tail !== undefined && flags.tail !== '' ? Number(flags.tail) : 30;
      await showBuildLogById(buildId, tail, flags.save || null, flags.json || null);
    } else if (cmd === 'run') {
      const hexOrNum = flags.pipeline || list[1];
      if (!hexOrNum) throw new Error('缺少流水线：run <hexId|数字号> [--catelog X] [--case-branch B] [--dry-run]');
      await runPipeline(hexOrNum, {
        catelog: flags.catelog || null,
        caseFilter: flags['case-filter'] || null,
        caseBranch: flags['case-branch'] || null,
        tlxBranch: flags['tlx-branch'] || null,
        arch: flags.arch || null,
        gitUrl: flags['git-url'] || null,
        gitBranch: flags['git-branch'] || null,
        dryRun: flags['dry-run'] !== undefined,
      });
    } else {
      console.log(`未知命令: ${cmd || '(空)'}`);
      console.log(`用法: node crh-env-manage.mjs {index|add|remove|ensure|builds|buildlog|run} [--options]（见文件头注释）`);
      process.exit(1);
    }
  } catch (e) {
    console.error(`\n错误: ${e.message}`);
    process.exit(1);
  }
})();
