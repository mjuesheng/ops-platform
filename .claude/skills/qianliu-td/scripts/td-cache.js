// TD 缓存模块——避免每次跑 list-required-fields 都打网关 18+ 次 API 触发 429
//
// 缓存目录结构：~/.qianliu/cache/td/
//   ├── products/<productId>/
//   │   ├── required-fields.json    # 必填字段清单 + 选项（TTL 1 天）
//   │   ├── linkage-blacklist.json  # 联动父值拉不到选项的永久黑名单
//   │   └── success-records.jsonl   # 实测成功提单的字段组合（永久追加）
//
// 触发刷新：默认读缓存，--refresh flag 强制重拉，TTL 过期自动重拉

const fs = require('fs');
const path = require('path');
const os = require('os');

const CACHE_ROOT = path.join(os.homedir(), '.qianliu', 'cache', 'td');
const TTL_REQUIRED_FIELDS_MS = 24 * 60 * 60 * 1000;        // 1 天

function productDir(productId) {
  return path.join(CACHE_ROOT, 'products', String(productId));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeJson(filePath, data) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function isExpired(cachedAt, ttlMs) {
  return Date.now() - cachedAt > ttlMs;
}

// ── required-fields.json ─────────────────────────────────────
// 缓存 list-required-fields --withOptions 的完整输出（含选项 + 预扫结果）

function getRequiredFields(productId) {
  const f = path.join(productDir(productId), 'required-fields.json');
  const data = readJson(f);
  if (!data || !data.cached_at) return null;
  if (isExpired(data.cached_at, TTL_REQUIRED_FIELDS_MS)) return null;
  return data;
}

function setRequiredFields(productId, result) {
  const f = path.join(productDir(productId), 'required-fields.json');
  writeJson(f, {
    cached_at: Date.now(),
    product_id: productId,
    required_count: result.required_count,
    fields: result.fields,
  });
}

// ── success-records.jsonl ─────────────────────────────────────
// 实测成功提单的字段组合，追加写，每行一个 JSON
// 推荐值从这里取（比凭印象标 Recommended 透明——能告诉用户"上次 2026-07-23 这个组合成功提过单"）

function appendSuccessRecord(productId, record) {
  const f = path.join(productDir(productId), 'success-records.jsonl');
  ensureDir(path.dirname(f));
  const line = JSON.stringify({
    timestamp: Date.now(),
    date: new Date().toISOString().slice(0, 10),
    product_id: productId,
    defect_key: record.defect_key || null,
    fields: record.fields || {},
  }) + '\n';
  fs.appendFileSync(f, line, 'utf8');
}

function listSuccessRecords(productId) {
  const f = path.join(productDir(productId), 'success-records.jsonl');
  if (!fs.existsSync(f)) return [];
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  return lines.map(line => {
    try { return JSON.parse(line); } catch (e) { return null; }
  }).filter(Boolean);
}

// 查最新成功记录里的字段值（用于推荐）
// 返回 { field_key: { value, last_used_date, defect_key } }
function getRecommendedValues(productId) {
  const records = listSuccessRecords(productId);
  if (records.length === 0) return {};
  // 倒序遍历，每个字段取最近一次成功的值
  const recommendations = {};
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (!r.fields) continue;
    for (const [k, v] of Object.entries(r.fields)) {
      if (recommendations[k]) continue;
      if (v === '' || v == null) continue;
      recommendations[k] = {
        value: v,
        last_used_date: r.date,
        defect_key: r.defect_key,
      };
    }
  }
  return recommendations;
}

// ── linkage-blacklist.json ─────────────────────────────────────
// 联动预扫验证过的不可达父选项（子选项为空 → 提不了单），永久缓存。
// preScanLinkage 探到子空时写入；下次 list-required-fields 直接按黑名单剔父选项，
// 不再打网关探测，避免重复 N 次 API 触发 429。
// --refresh 清空黑名单重探测（用户主动重置入口）。

function getLinkageBlacklist(productId) {
  const f = path.join(productDir(productId), 'linkage-blacklist.json');
  const data = readJson(f);
  if (!data || !Array.isArray(data.removed)) return {};
  // removed 是数组 [ { parent, options: [id,...] } ] → Map 化方便查询
  const map = {};
  for (const e of data.removed) {
    if (e && e.parent && Array.isArray(e.options)) {
      map[e.parent] = new Set(e.options.map(String));
    }
  }
  return map;
}

function appendLinkageBlacklist(productId, parent, optionIds) {
  if (!optionIds || optionIds.length === 0) return;
  const f = path.join(productDir(productId), 'linkage-blacklist.json');
  const existing = readJson(f) || { cached_at: Date.now(), removed: [] };
  let entry = existing.removed.find(e => e.parent === parent);
  if (!entry) {
    entry = { parent, options: [] };
    existing.removed.push(entry);
  }
  const set = new Set(entry.options.map(String));
  for (const id of optionIds) set.add(String(id));
  entry.options = Array.from(set);
  existing.cached_at = Date.now();
  writeJson(f, existing);
}

function clearLinkageBlacklist(productId) {
  const f = path.join(productDir(productId), 'linkage-blacklist.json');
  try { fs.unlinkSync(f); } catch (e) { /* 不存在 OK */ }
}

// ── 跨产品联动关系 ──────────────────────────────────────────
// 联动关系元数据（哪些字段是联动子字段，父字段 body key 名等）当前在 cli.js
// 用 LINKAGE_PARENT_TO_CHILD 常量写死，本文件不维护联动关系缓存（YAGNI）。

module.exports = {
  CACHE_ROOT,
  TTL_REQUIRED_FIELDS_MS,
  getRequiredFields,
  setRequiredFields,
  appendSuccessRecord,
  listSuccessRecords,
  getRecommendedValues,
  getLinkageBlacklist,
  appendLinkageBlacklist,
  clearLinkageBlacklist,
};
