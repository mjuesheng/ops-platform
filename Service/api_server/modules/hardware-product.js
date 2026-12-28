'use strict';

/**
 * 硬件产品类型解析。
 *
 * 平台产品 HCI&SCP 合并后，env_info.platform_product_code 只区分平台范围（hci / ske / hosted_cloud / acg），
 * 而采集器端口、进程模板、SSH 参数等硬件相关行为仍要区分 HCI 与 SCP。
 * 这里统一从硬件信息平台（hardware_db）取真实硬件产品：只有平台范围是 hci 时才查，
 * 避免把 SKE / ACG / 托管云环境误判成 HCI。
 */
const hardwareDb = require('../../export_service/hardware_db');
const logger = require('../../utils/logger');
const { canonicalProduct } = require('./product-codes');

const log = logger.createLogger('hardware-product');

/**
 * @param {string} clusterIp 环境 IP
 * @param {string} platformCode 平台产品编码（env_info.platform_product_code）
 * @returns {Promise<string>} 'scp' | 'hci' | 'ske' | 'hosted_cloud' | 'acg'
 */
async function hardwareProductOf(clusterIp, platformCode) {
    const platform = canonicalProduct(platformCode) || 'hci';
    if (platform !== 'hci') return platform;
    const ip = String(clusterIp || '').trim();
    if (!ip) return platform;
    try {
        const info = await hardwareDb.getClusterInfo(ip);
        if (String(info?.product || '').toLowerCase() === 'scp') return 'scp';
    } catch (e) {
        log.warn(`[产品] 读取硬件产品类型失败 ${ip}: ${e.message}`);
    }
    return platform;
}

module.exports = { hardwareProductOf };
