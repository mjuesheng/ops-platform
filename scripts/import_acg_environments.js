#!/usr/bin/env node
/**
 * 导入 ACG 环境数据。
 *
 * 数据来源：参考平台（125:8191）导出到 JSON 的 ACG 环境行，字段与参考库
 * env_info 对齐；凭据可以是明文，也可以是参考平台的 AES-256-GCM 密文
 * （v1:iv:tag:ciphertext），密文需要 OPS_SECRET_KEY/OPS_SECRET_KEY_ID。
 *
 * 用法：
 *   node scripts/import_acg_environments.js --file /tmp/acg-envs.json --dry-run
 *   OPS_SECRET_KEY=... node scripts/import_acg_environments.js --file /tmp/acg-envs.json --apply
 *
 * 规则：
 *   - 只导入 product_code/platform_product_code 为 acg 的行；其他产品过滤并计数。
 *   - env_key 已存在且属于 acg：更新；属于其他产品：冲突跳过。
 *   - cluster_ip 被其他环境占用：冲突跳过，不抢占。
 *   - 默认 dry-run，必须显式 --apply 才写库。
 *   - 不打印任何口令。
 */

'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('../config');
const mysql = require('mysql2/promise');

const PRODUCT = 'acg';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function parseArgs(argv) {
  const args = { apply: false, file: null, product: PRODUCT };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--apply') args.apply = true;
    else if (item === '--dry-run') args.apply = false;
    else if (item === '--file') args.file = argv[++i];
    else if (item === '--product') args.product = argv[++i];
    else if (item === '--help' || item === '-h') args.help = true;
    else throw new Error(`未知参数: ${item}`);
  }
  return args;
}

function text(value, max) {
  if (value == null) return null;
  const result = String(value).trim();
  if (!result) return null;
  return result.slice(0, max);
}

function port(value) {
  if (value == null || value === '') return 22;
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 65535 ? n : 22;
}

function mysqlDateTime(value) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).formatToParts(date);
  const pick = type => parts.find(part => part.type === type)?.value || '00';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}:${pick('second')}`;
}

function decryptEnvelope(envelope, rawKey, keyId) {
  const parts = String(envelope || '').split(':');
  if (parts.length !== 4) throw new Error('凭据密文格式错误');
  const [version, ivB64, tagB64, ciphertextB64] = parts;
  if (version !== keyId) throw new Error(`凭据密钥版本不匹配（${version} != ${keyId}）`);
  if (!rawKey) throw new Error('存在加密凭据，但未配置 OPS_SECRET_KEY');
  const key = Buffer.from(rawKey, 'base64');
  if (key.length !== 32) throw new Error('OPS_SECRET_KEY 必须是 32 字节 base64');
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('凭据密文格式错误');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

function resolveSecret(row, plainField, encryptedField, options) {
  if (row[plainField]) return text(row[plainField], 256);
  const envelope = row[encryptedField];
  if (!envelope) return null;
  return text(decryptEnvelope(envelope, options.secretKey, options.secretKeyId), 256);
}

function normalizeRow(row, options) {
  const sourceProduct = text(row.product_code || row.platform_product_code || row.product, 32);
  if (sourceProduct && sourceProduct.toLowerCase() !== options.product) return { filtered: true };
  const clusterIp = text(row.cluster_ip, 64);
  const envKey = text(row.env_key, 64) || (clusterIp ? `${options.product}-${clusterIp.replace(/[^a-z0-9]+/gi, '-')}` : null);
  if (!envKey || !clusterIp) return { invalid: true, reason: '缺少 env_key 或 cluster_ip' };
  const probeAt = mysqlDateTime(row.probe_at);
  return {
    env_key: envKey,
    env_type: String(row.env_type || 'CLUSTER').toUpperCase() === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
    cluster_ip: clusterIp,
    platform_product_code: options.product,
    ssh_port: port(row.ssh_port),
    ssh_user: text(row.ssh_user, 64) || 'root',
    collect_password: resolveSecret(row, 'collect_password', 'collect_password_encrypted', options),
    acg_username: text(row.acg_username, 128),
    acg_password: resolveSecret(row, 'acg_password', 'acg_password_encrypted', options),
    env_usage: text(row.env_usage, 256),
    env_user: text(row.env_user, 128),
    maintainer: text(row.maintainer, 128),
    product_version: text(row.product_version, 128),
    log_server_ip: text(row.log_server_ip, 64),
    arch: text(row.arch, 16),
    node_count: Number.isInteger(Number(row.node_count)) ? Number(row.node_count) : null,
    node_ips: row.node_ips == null ? null : (typeof row.node_ips === 'string' ? row.node_ips : JSON.stringify(row.node_ips)),
    probe_status: text(row.probe_status, 16),
    probe_at: probeAt,
    probe_error: text(row.probe_error, 512)
  };
}

function printHelp() {
  console.log(`用法: node scripts/import_acg_environments.js --file <json> [--apply] [--product acg]

默认 dry-run。加密凭据需要环境变量 OPS_SECRET_KEY（32 字节 base64）和 OPS_SECRET_KEY_ID（默认 v1）。`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.file) {
    printHelp();
    process.exit(args.help ? 0 : 1);
  }
  const options = {
    product: String(args.product || PRODUCT).toLowerCase(),
    secretKey: process.env.OPS_SECRET_KEY,
    secretKeyId: process.env.OPS_SECRET_KEY_ID || 'v1'
  };
  const payload = JSON.parse(fs.readFileSync(args.file, 'utf8'));
  const rows = Array.isArray(payload) ? payload : (Array.isArray(payload.environments) ? payload.environments : []);
  if (!rows.length) throw new Error('输入文件没有环境数据');

  const dbConfig = config.getDatabaseConfig();
  const pool = mysql.createPool({ ...dbConfig, waitForConnections: true, connectionLimit: 5 });

  const summary = {
    mode: args.apply ? 'apply' : 'dry-run',
    total: rows.length,
    imported: 0,
    updated: 0,
    unchanged: 0,
    filtered: 0,
    conflicts: 0,
    failed: 0,
    conflict_items: [],
    failed_items: []
  };

  try {
    for (const source of rows) {
      let item;
      try {
        item = normalizeRow(source, options);
      } catch (error) {
        summary.failed += 1;
        summary.failed_items.push({ env_key: source.env_key || null, reason: error.message });
        continue;
      }
      if (item.filtered) { summary.filtered += 1; continue; }
      if (item.invalid) {
        summary.failed += 1;
        summary.failed_items.push({ env_key: source.env_key || null, reason: item.reason });
        continue;
      }

      const [byKey] = await pool.query(
        'SELECT id, env_key, cluster_ip, platform_product_code FROM env_info WHERE env_key = ? LIMIT 1',
        [item.env_key]
      );
      const [byIp] = await pool.query(
        'SELECT id, env_key, cluster_ip, platform_product_code FROM env_info WHERE cluster_ip = ? LIMIT 1',
        [item.cluster_ip]
      );
      const existing = byKey[0] || byIp[0] || null;

      if (existing && String(existing.platform_product_code || '').toLowerCase() !== options.product) {
        summary.conflicts += 1;
        summary.conflict_items.push({
          env_key: item.env_key,
          reason: `环境已归属 ${existing.platform_product_code || '未归属'}（${existing.env_key}）`
        });
        continue;
      }
      if (existing && existing.env_key !== item.env_key && existing.cluster_ip === item.cluster_ip) {
        summary.conflicts += 1;
        summary.conflict_items.push({
          env_key: item.env_key,
          reason: `IP ${item.cluster_ip} 已被 ${existing.env_key} 占用`
        });
        continue;
      }

      const columns = Object.keys(item);
      if (!args.apply) {
        if (existing) summary.updated += 1;
        else summary.imported += 1;
        continue;
      }

      if (existing) {
        // 探活字段由 ACG 探活链路维护，重复导入时不回写，避免用参考平台的旧状态覆盖线上结果。
        const volatile = new Set(['env_key', 'probe_status', 'probe_at', 'probe_error', 'node_ips', 'arch', 'node_count']);
        const updates = columns.filter(column => !volatile.has(column));
        await pool.query(
          `UPDATE env_info SET ${updates.map(column => `${column} = ?`).join(', ')}, update_time = NOW() WHERE id = ?`,
          [...updates.map(column => item[column]), existing.id]
        );
        summary.updated += 1;
      } else {
        await pool.query(
          `INSERT INTO env_info (${columns.join(', ')}, create_time, update_time)
           VALUES (${columns.map(() => '?').join(', ')}, NOW(), NOW())`,
          columns.map(column => item[column])
        );
        summary.imported += 1;
      }
    }
  } finally {
    await pool.end();
  }

  console.log(JSON.stringify(summary, null, 2));
  if (summary.failed > 0) process.exitCode = 1;
}

main().catch(error => {
  console.error(`导入失败: ${error.message}`);
  process.exit(1);
});
