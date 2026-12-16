/**
 * HCI 存储查询 & 告警模块
 * 查询 storelist 和 vs_get_volume_list，超过阈值（默认80%）的存储生成告警文本
 */

const { HciSession } = require('./client');
const logger = require('../../utils/logger');
const log = logger.createLogger('hci');

const STORELIST_URL = (ip) => `https://${ip}/vapi/extjs/vtpstorage/storelist?lt256g_not_display=1&no_show_nof=1&start=0&limit=256`;
const VOLUMES_URL   = (ip) => `https://${ip}/vapi/json/vs/vs_status/vs_get_volume_list`;

const STORAGE_THRESHOLD = 80; // 使用率 > 80% 触发告警

/**
 * 获取存储告警列表
 * @param {string} clusterIp - 集群管理 IP
 * @param {string} nodeIp - 节点 IP（用于认证，实际使用 clusterIp 作为 API 地址）
 * @param {string} password - 前台登录密码（原始密码，不加 sangfornetwork 后缀）
 * @param {string} [user='admin'] - 前台登录用户名
 * @returns {Promise<string[]>} 告警信息数组，格式 "存储名: xx%"
 */
async function getStorageAlerts(clusterIp, nodeIp, password, user = 'admin') {
    const session = HciSession.getSession(clusterIp, user, password);
    try {
        await session.login();
    } catch (err) {
        log.error(`[HCI存储] 登录失败 cluster=${clusterIp}: ${err.message}`);
        return [];
    }

    const alerts = [];

    try {
        // 并行请求存储列表 + 卷列表
        const [storeResult, volResult] = await Promise.all([
            session.get(STORELIST_URL(clusterIp)),
            session.get(VOLUMES_URL(clusterIp)),
        ]);

        // 本地/NFS/FC/S3/虚拟存储
        const storeData = storeResult?.data || {};
        for (const section of ['local', 'nfs', 'fc', 's3', 'virtual_storage']) {
            for (const s of (storeData[section] || [])) {
                const usedPct = parseFloat(s.used_ratio || 0);
                if (usedPct > STORAGE_THRESHOLD) {
                    alerts.push(`${s.name || s.id}: ${usedPct.toFixed(1)}%`);
                    log.warn(`[HCI存储] 告警 cluster=${clusterIp} storage=${s.name || s.id} used=${usedPct.toFixed(1)}%`);
                }
            }
        }

        // 虚拟存储卷
        const volItems = volResult?.data?.volumes || [];
        for (const v of volItems) {
            const usedPct = v.total > 0 ? (v.used / v.total * 100) : 0;
            if (usedPct > STORAGE_THRESHOLD) {
                alerts.push(`${v.name}: ${usedPct.toFixed(1)}%`);
                log.warn(`[HCI存储] 告警 cluster=${clusterIp} volume=${v.name} used=${usedPct.toFixed(1)}%`);
            }
        }

        log.info(`[HCI存储] cluster=${clusterIp} 共 ${alerts.length} 个告警`);
    } catch (err) {
        log.error(`[HCI存储] 查询失败 cluster=${clusterIp}: ${err.message}`);
    }

    return alerts;
}

/**
 * 获取所有存储和卷的基本信息（用于 GC 扫描列表）
 * @param {string} clusterIp
 * @param {string} nodeIp
 * @param {string} password
 * @param {string} [user='admin'] - 前台登录用户名
 * @returns {Promise<{storages: Array, volumes: Array}>}
 */
async function getAllStorageInfo(clusterIp, nodeIp, password, user = 'admin') {
    const session = HciSession.getSession(clusterIp, user, password);
    await session.login();

    const [storeResult, volResult] = await Promise.all([
        session.get(STORELIST_URL(clusterIp)),
        session.get(VOLUMES_URL(clusterIp)),
    ]);

    const storeData = storeResult?.data || {};
    const storages = [];
    for (const section of ['local', 'nfs', 'fc', 's3', 'virtual_storage']) {
        for (const s of (storeData[section] || [])) {
            storages.push({ id: s.id, name: s.name, type: 'storage', section });
        }
    }

    const volumes = (volResult?.data?.volumes || []).map(v => ({
        id: v.id, name: v.name, type: 'volume'
    }));

    return { storages, volumes };
}

module.exports = { getStorageAlerts, getAllStorageInfo, STORAGE_THRESHOLD };