#!/usr/bin/env node
/**
 * 升级包清理定时任务
 * 每日 0 点清理 upgrade_pkg 目录下的文件
 */

const path = require('path');
const fs = require('fs');
const config = require('../../config');
const { formatLocalDate } = require('../utils/date');
const { formatSize } = require('../utils/format');

// 清理阈值（天）：清理超过此天数的文件
const CLEANUP_DAYS = process.env.CLEANUP_DAYS ? parseInt(process.env.CLEANUP_DAYS) : 5;

/**
 * 通用目录清理函数
 * @param {string} dir - 要清理的目录
 * @param {string} label - 日志标签
 * @returns {Promise<{cleaned: number, size: number}>}
 */
async function cleanupDir(dir, label) {
  if (!fs.existsSync(dir)) {
    return { cleaned: 0, size: 0 };
  }

  const cutoffTime = Date.now() - CLEANUP_DAYS * 24 * 60 * 60 * 1000;
  const cutoffDate = new Date(cutoffTime);
  const files = fs.readdirSync(dir);
  let cleanedCount = 0;
  let cleanedSize = 0;

  for (const file of files) {
    const filePath = path.join(dir, file);
    try {
      const stats = fs.statSync(filePath);
      if (stats.isFile() && stats.mtimeMs < cutoffTime) {
        // 必须真的删：此前只计数+打印「已删除」，文件原地不动，
        // 截图目录每轮都报“删除 N 个”却永不回收空间（与下方 cleanupUpgradePkg 的写法不一致）。
        fs.unlinkSync(filePath);
        cleanedCount++;
        cleanedSize += stats.size;
        console.log(`[${label}] 已删除: ${file} (${formatSize(stats.size)})`);
      }
    } catch (err) {
      console.error(`[${label}] 处理文件失败 ${file}: ${err.message}`);
    }
  }

  console.log(`[${label}] 清理完成: 删除 ${cleanedCount} 个文件, 共 ${formatSize(cleanedSize)}`);
  return { cleaned: cleanedCount, size: cleanedSize };
}

// 清理升级包目录
async function cleanupUpgradePkg() {
  const upgradeDir = config.loadUpgradePkgConfig().upgrade_pkg?.mount_path || '/var/dfx-ops-console/upgrade_pkg';

  console.log(`[升级包清理] 开始清理 ${upgradeDir}`);
  console.log(`[升级包清理] 保留天数: ${CLEANUP_DAYS} 天`);

  // 确保目录存在
  if (!fs.existsSync(upgradeDir)) {
    console.log(`[升级包清理] 目录不存在，无需清理: ${upgradeDir}`);
    return { cleaned: 0, size: 0 };
  }

  // 计算截止时间
  const cutoffTime = Date.now() - CLEANUP_DAYS * 24 * 60 * 60 * 1000;
  const cutoffDate = new Date(cutoffTime);
  console.log(`[升级包清理] 清理 ${formatLocalDate(cutoffDate)} 之前的文件`);

  const files = fs.readdirSync(upgradeDir);
  let cleanedCount = 0;
  let cleanedSize = 0;
  let keptCount = 0;
  let keptSize = 0;

  for (const file of files) {
    const filePath = path.join(upgradeDir, file);

    try {
      const stats = fs.statSync(filePath);

      // 跳过目录
      if (stats.isDirectory()) {
        continue;
      }

      // 检查文件修改时间
      if (stats.mtimeMs < cutoffTime) {
        // 删除文件
        const fileSize = stats.size;
        fs.unlinkSync(filePath);
        cleanedCount++;
        cleanedSize += fileSize;
        console.log(`[升级包清理] 已删除: ${file} (${formatSize(fileSize)})`);
      } else {
        keptCount++;
        keptSize += stats.size;
      }
    } catch (err) {
      console.error(`[升级包清理] 处理文件失败 ${file}: ${err.message}`);
    }
  }

  console.log(`[升级包清理] 清理完成:`);
  console.log(`  - 删除: ${cleanedCount} 个文件, 共 ${formatSize(cleanedSize)}`);
  console.log(`  - 保留: ${keptCount} 个文件, 共 ${formatSize(keptSize)}`);

  return { cleaned: cleanedCount, size: cleanedSize };
}

// 清理截图目录
async function cleanupScreenshots() {
  return cleanupDir(
    path.join(config.loadUpgradePkgConfig().upgrade_pkg?.mount_path || '/var/dfx-ops-console/upgrade_pkg', 'screenshots'),
    '截图清理'
  );
}

// 主函数
async function main() {
  console.log(`[升级包清理] ${new Date().toLocaleString('zh-CN')} 启动清理任务...`);

  try {
    const r1 = await cleanupUpgradePkg();
    const r2 = await cleanupScreenshots();
    console.log(`[升级包清理] 任务完成，删除 ${r1.cleaned + r2.cleaned} 个文件`);
    process.exit(0);
  } catch (err) {
    console.error(`[升级包清理] 清理失败: ${err.message}`);
    process.exit(1);
  }
}

main();
