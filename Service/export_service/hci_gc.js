/**
 * HCI 垃圾扫描 — 任务管理
 *
 * 职责：
 *   - 创建 GC 任务，分配 taskId
 *   - 启动后台执行，逐个存储调用 hci/gc 的纯函数
 *   - 每个步骤完成后更新任务状态，供前端轮询
 *
 * hci/gc.js 只负责发请求给 HCI，不涉及任务状态
 */

const { HciSession } = require('./hci/client');
const {
    triggerScan, waitForScanComplete, getRefuxFiles,
    deleteWasteFiles, waitForDeleteComplete
} = require('./hci/gc');
const config = require('../../config');
const hardwareDb = require('./hardware_db');
const logger = require('../utils/logger');
const log = logger.createLogger('hci_gc');

// ==================== 常量 ====================

const STEPS = {
    PENDING:   'pending',
    SCANNING:  'scanning',
    QUERYING:  'querying',
    DELETING:  'deleting',
    DONE:      'done',
    ERROR:     'error'
};

const STEP_LABELS = {
    pending:   '待处理',
    scanning:  '扫描中',
    querying:  '查询文件',
    deleting:  '删除中',
    done:      '完成',
    error:     '失败'
};

// ==================== 任务存储 ====================

/** @type {Map<string, object>} taskId → taskState */
const gcTasks = new Map();

/**
 * 创建任务
 * @param {string} clusterIp
 * @param {Array} items [{id, name, type}]
 * @returns {string} taskId
 */
function createTask(clusterIp, items) {
    const taskId = `gc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    gcTasks.set(taskId, {
        clusterIp,
        items: items.map(i => ({
            id: i.id, name: i.name || i.id, type: i.type,
            step: STEPS.PENDING, message: '', result: null
        })),
        status: 'running',
        startTime: Date.now()
    });
    log.info(`[GC] 创建任务 taskId=${taskId} clusterIp=${clusterIp} items=${items.length}`);
    return taskId;
}

/**
 * 获取任务状态（供前端轮询）
 */
function getTaskStatus(taskId) {
    return gcTasks.get(taskId) || null;
}

/**
 * 更新存储项状态
 */
function _setItemStep(taskId, index, step, message, result) {
    const t = gcTasks.get(taskId);
    if (!t || !t.items[index]) return;
    t.items[index].step = step;
    t.items[index].message = message;
    t.items[index].result = result;
}

// ==================== 后台执行 ====================

/**
 * 后台执行 GC（不阻塞）
 */
function _runInBackground(taskId, clusterIp, nodeIp, password) {
    const task = gcTasks.get(taskId);
    if (!task) return;

    _runCore(taskId, clusterIp, password)
        .then(() => { if (gcTasks.get(taskId)) gcTasks.get(taskId).status = 'done'; })
        .catch(err => {
            log.error(`[GC] 任务异常 taskId=${taskId}: ${err.message}`);
            const t = gcTasks.get(taskId);
            if (t) {
                t.status = 'error';
                // 把最后一个非完成项标为错误
                for (let i = task.items.length - 1; i >= 0; i--) {
                    if (t.items[i].step !== STEPS.DONE && t.items[i].step !== STEPS.ERROR) {
                        t.items[i].step = STEPS.ERROR;
                        t.items[i].message = err.message;
                    }
                }
            }
        });
}

async function _runCore(taskId, clusterIp, password) {
    const task = gcTasks.get(taskId);
    const cluster = await hardwareDb.getClusterInfo(clusterIp);
    const product = (cluster?.product || 'hci').toLowerCase();
    const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
    const frontUser = productConfig.front_user || 'admin';
    const session = HciSession.getSession(clusterIp, frontUser, password);
    await session.login();

    for (let i = 0; i < task.items.length; i++) {
        const item = task.items[i];

        // ① 扫描
        _setItemStep(taskId, i, STEPS.SCANNING, '触发扫描...', null);
        const scanUpid = await triggerScan(clusterIp, item.id, session);
        if (!scanUpid) {
            _setItemStep(taskId, i, STEPS.ERROR, '触发扫描失败，未返回 UPID', null);
            continue;
        }

        // ② 等待扫描完成
        _setItemStep(taskId, i, STEPS.SCANNING, '等待扫描完成...', null);
        const scanOk = await waitForScanComplete(clusterIp, scanUpid, session);
        if (!scanOk) {
            _setItemStep(taskId, i, STEPS.ERROR, '扫描超时', { scanUpid });
            continue;
        }

        // ③ 查询可清理文件
        _setItemStep(taskId, i, STEPS.QUERYING, '查询可清理文件...', null);
        const files = await getRefuxFiles(clusterIp, item.id, session);

        if (files.length === 0) {
            _setItemStep(taskId, i, STEPS.DONE, '无垃圾文件', { fileCount: 0 });
            continue;
        }

        // ④ 删除
        _setItemStep(taskId, i, STEPS.DELETING, `删除 ${files.length} 个文件...`, null);
        const filePaths = files.map(f => f.path);
        const deleteUpid = await deleteWasteFiles(clusterIp, item.id, filePaths, session);

        // ⑤ 等待删除完成
        const deleteOk = await waitForDeleteComplete(clusterIp, deleteUpid, session);
        const totalSize = files.reduce((s, f) => s + (parseInt(f.size) || 0), 0);

        if (!deleteOk) {
            _setItemStep(taskId, i, STEPS.ERROR, '删除超时', { scanUpid, deleteUpid, fileCount: files.length });
            continue;
        }

        _setItemStep(taskId, i, STEPS.DONE,
            `已清理 ${files.length} 个文件，释放 ${(totalSize / 1024 / 1024).toFixed(1)} MB`,
            { fileCount: files.length, totalSize }
        );
    }
}

// ==================== 辅助 ====================

/**
 * 查询可清理文件列表（用户预览用）
 */
async function getHciGcFiles(clusterIp, storageId, nodeIp, password) {
    const cluster = await hardwareDb.getClusterInfo(clusterIp);
    const product = (cluster?.product || 'hci').toLowerCase();
    const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
    const frontUser = productConfig.front_user || 'admin';
    const session = HciSession.getSession(clusterIp, frontUser, password);
    await session.login();
    return getRefuxFiles(clusterIp, storageId, session);
}

// ==================== 对外接口 ====================

/**
 * 启动 GC 任务
 * @param {string} clusterIp
 * @param {string} nodeIp
 * @param {string} password
 * @param {Array} selectedItems [{id, name, type}]
 * @returns {string} taskId
 */
function startGcTask(clusterIp, nodeIp, password, selectedItems) {
    const taskId = createTask(clusterIp, selectedItems);
    _runInBackground(taskId, clusterIp, nodeIp, password);
    return taskId;
}

module.exports = { startGcTask, getTaskStatus, getHciGcFiles, STEP_LABELS, STEPS };