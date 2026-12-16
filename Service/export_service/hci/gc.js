/**
 * HCI 垃圾扫描完整流程
 * 1. triggerScan    触发扫描 → UPID
 * 2. waitForScanComplete 轮询直到 process=0
 * 3. getRefuxFiles  查询可清理文件列表
 * 4. deleteWasteFiles  删除垃圾文件 → UPID
 */

const { HciSession } = require('./client');
const logger = require('../../utils/logger');
const log = logger.createLogger('hci');

const GC_SCAN_URL      = (ip) => `https://${ip}/vapi/json/vtpstorage/update_refues_files`;
const GC_PROGRESS_URL  = (ip) => `https://${ip}/vapi/json/log/process`;
const GC_FILES_URL     = (ip) => `https://${ip}/vapi/json/vtpstorage/get_refues_files`;
const GC_DELETE_URL    = (ip) => `https://${ip}/vapi/json/vtpstorage/delete_waste_files`;

/**
 * 触发存储垃圾扫描
 * @param {string} clusterIp
 * @param {string} storageId - 存储 ID（来自 storelist 的 id 字段）
 * @param {HciSession} session - 已登录的 HCI 会话
 * @returns {Promise<string>} UPID 字符串
 */
async function triggerScan(clusterIp, storageId, session) {
    const body = new URLSearchParams({ storageid: storageId });
    const result = await session.post(GC_SCAN_URL(clusterIp), body);
    const upid = (result?.data || '').toString();
    log.info(`[HCI GC] 扫描已触发 storageId=${storageId} upid=${upid.substring(0, 60)}`);
    return upid;
}

/**
 * 轮询扫描进度，直到 process=0（完成）或超时
 * @param {string} clusterIp
 * @param {string} upid - 扫描任务 ID
 * @param {HciSession} session
 * @param {number} maxWaitMs - 最大等待时间，默认 120s
 * @returns {Promise<boolean>} true=完成，false=超时
 */
async function waitForScanComplete(clusterIp, upid, session, maxWaitMs = 120000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
        await new Promise(r => setTimeout(r, 3000));
        const result = await session.get(`${GC_PROGRESS_URL(clusterIp)}?upid=${encodeURIComponent(upid)}`);
        const process = result?.data?.process;
        if (process === '0' || process === 0) {
            log.info(`[HCI GC] 扫描完成 upid=${upid.substring(0, 60)}`);
            return true;
        }
    }
    log.warn(`[HCI GC] 扫描超时 upid=${upid.substring(0, 60)}`);
    return false;
}

/**
 * 查询可清理文件列表
 * @param {string} clusterIp
 * @param {string} storageId
 * @param {HciSession} session
 * @returns {Promise<Array>} file_info 数组，含 path, name, size, sugdeleted
 */
async function getRefuxFiles(clusterIp, storageId, session) {
    const result = await session.get(`${GC_FILES_URL(clusterIp)}?storageid=${encodeURIComponent(storageId)}`);
    const files = result?.data?.file_info || [];
    log.info(`[HCI GC] 存储 ${storageId} 可清理文件 ${files.length} 个`);
    return files;
}

/**
 * 删除垃圾文件
 * @param {string} clusterIp
 * @param {string} storageId - 存储 ID（不含存储前缀路径）
 * @param {string[]} filePaths - 文件路径列表（来自 getRefuxFiles 的 path 字段）
 * @param {HciSession} session
 * @returns {Promise<string>} 删除任务的 UPID
 */
async function deleteWasteFiles(clusterIp, storageId, filePaths, session) {
    if (filePaths.length === 0) return '';
    const fpath = filePaths.join(',');
    const body = new URLSearchParams({ storeid: storageId, fpath });
    const result = await session.post(GC_DELETE_URL(clusterIp), body);
    const upid = (result?.data || '').toString();
    log.info(`[HCI GC] 删除已触发 storageId=${storageId} count=${filePaths.length} upid=${upid.substring(0, 60)}`);
    return upid;
}

/**
 * 轮询删除进度，直到 process=0（完成）或超时
 * @param {string} clusterIp
 * @param {string} upid - 删除任务 ID
 * @param {HciSession} session
 * @param {number} maxWaitMs - 最大等待时间，默认 300s（删除涉及磁盘IO，时间较长）
 * @returns {Promise<boolean>} true=完成，false=超时
 */
async function waitForDeleteComplete(clusterIp, upid, session, maxWaitMs = 300000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
        await new Promise(r => setTimeout(r, 5000));
        const result = await session.get(`${GC_PROGRESS_URL(clusterIp)}?upid=${encodeURIComponent(upid)}`);
        const process = result?.data?.process;
        if (process === '0' || process === 0) {
            log.info(`[HCI GC] 删除完成 upid=${upid.substring(0, 60)}`);
            return true;
        }
    }
    log.warn(`[HCI GC] 删除超时 upid=${upid.substring(0, 60)}`);
    return false;
}

/**
 * 执行完整的 GC 流程：扫描 → 查文件 → 删除
 * @param {string} clusterIp
 * @param {string} storageId
 * @param {HciSession} session
 * @returns {Promise<object>} 结果
 */
async function runGcForStorage(clusterIp, storageId, session) {
    // 1. 触发扫描
    const scanUpid = await triggerScan(clusterIp, storageId, session);
    if (!scanUpid) return { id: storageId, error: '触发扫描失败，未返回 UPID' };

    // 2. 等待扫描完成（最多2分钟）
    const done = await waitForScanComplete(clusterIp, scanUpid, session);
    if (!done) return { id: storageId, scanUpid, error: '扫描超时' };

    // 3. 查询文件列表
    const files = await getRefuxFiles(clusterIp, storageId, session);
    if (files.length === 0) {
        log.info(`[HCI GC] 存储 ${storageId} 无垃圾文件`);
        return { id: storageId, scanUpid, message: '无垃圾文件' };
    }

    // 4. 删除文件
    const filePaths = files.map(f => f.path);
    const deleteUpid = await deleteWasteFiles(clusterIp, storageId, filePaths, session);

    // 5. 等待删除完成（最多5分钟，磁盘IO较慢）
    const deleteDone = await waitForDeleteComplete(clusterIp, deleteUpid, session);
    if (!deleteDone) return { id: storageId, scanUpid, deleteUpid, fileCount: files.length, error: '删除超时' };

    const totalSize = files.reduce((sum, f) => sum + (parseInt(f.size) || 0), 0);
    log.info(`[HCI GC] 存储 ${storageId} 清理完成，删除 ${files.length} 个文件，释放 ${(totalSize / 1024 / 1024).toFixed(1)} MB`);

    return {
        id: storageId,
        scanUpid,
        deleteUpid,
        fileCount: files.length,
        totalSize,
        message: `已清理 ${files.length} 个文件，释放 ${(totalSize / 1024 / 1024).toFixed(1)} MB`
    };
}

module.exports = {
    triggerScan,
    waitForScanComplete,
    waitForDeleteComplete,
    getRefuxFiles,
    deleteWasteFiles,
    runGcForStorage
};