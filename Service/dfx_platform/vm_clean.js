/**
 * 残留虚拟机清理模块
 *
 * 集成自离线脚本 vm_clean.py：按名称批量清理 HCI 环境上自动化残留的虚拟机。
 * 相比脚本，改为原生调用 HCI vAPI（复用 HciSession），不依赖 e-cloud / Python 环境。
 *
 * 支持：多环境批量、名称模糊/精确匹配、按分组过滤、开机态自动关机、删除后回收站擦除。
 * 安全语义：默认 dry_run 只预览，需显式 confirm 才删除。
 */

const express = require('express');
const router = express.Router();
const config = require('../../config');
const hardwareDb = require('../export_service/hardware_db');
const hciVm = require('../export_service/hci/vm');
const logger = require('../utils/logger');
const log = logger.createLogger('vm_clean');

/**
 * 获取单个环境的前台登录凭证与产品类型
 * HCI vAPI 登录用「裸密码」，产品类型来自集群信息，用户名取 products.yaml 的 front_user
 * @param {string} envIp
 * @returns {Promise<{product: string, frontUser: string, password: string}|null>}
 */
async function getFrontAuth(envIp) {
    const clusterInfo = await hardwareDb.getClusterInfo(envIp);
    const product = (clusterInfo?.product || 'hci').toLowerCase();
    const productsConfig = config.loadProductsConfig();
    const productCfg = productsConfig[product] || productsConfig.hci;
    const frontUser = productCfg.front_user || 'admin';

    // SCP 用虚拟节点密码，其余用物理节点密码；均为裸密码（vAPI 登录不需要 sangfornetwork 后缀）
    const auth = product === 'scp'
        ? await hardwareDb.getVnodePassword(envIp)
        : await hardwareDb.getNodePassword(envIp);

    if (!auth || !auth.password) return null;
    return { product, frontUser, password: auth.password };
}

/**
 * 处理单个环境的清理
 * @param {string} envIp
 * @param {object} opts { keywords, exact, group, powerOff, purge, erase, confirm }
 * @returns {Promise<object>} 单环境结果
 */
async function cleanOneEnv(envIp, opts) {
    const auth = await getFrontAuth(envIp);
    if (!auth) {
        return { env_ip: envIp, status: 'failed', error: '未找到认证信息（密码缺失）' };
    }

    const base = { env_ip: envIp, env_type: auth.product };
    let session;
    try {
        session = await hciVm.login(envIp, auth.frontUser, auth.password);
    } catch (err) {
        log.error(`[残留VM清理] 登录失败 ${envIp}: ${err.message}`);
        return { ...base, status: 'failed', error: `登录失败: ${err.message}` };
    }

    let allVms;
    try {
        allVms = await hciVm.listVms(session);
    } catch (err) {
        log.error(`[残留VM清理] 获取虚拟机列表失败 ${envIp}: ${err.message}`);
        return { ...base, status: 'failed', error: `获取虚拟机列表失败: ${err.message}` };
    }

    const matched = hciVm.filterVms(allVms, opts.keywords, opts.exact, opts.group);
    const runningCount = matched.filter(v => hciVm.RUNNING_STATES.includes(hciVm.vmStatus(v))).length;

    const preview = matched.map(vm => ({
        vmid: hciVm.toVmid(vm.vmid),
        name: vm.name,
        status: hciVm.vmStatus(vm),
        groupname: vm.groupname || ''
    }));

    // 预览模式：只返回命中列表，不做任何变更
    if (!opts.confirm) {
        return {
            ...base,
            status: 'preview',
            total: allVms.length,
            matched_count: matched.length,
            running_count: runningCount,
            vms: preview
        };
    }

    if (matched.length === 0) {
        return { ...base, status: 'success', matched_count: 0, deleted_count: 0, vms: [] };
    }

    // 1) 对开机/挂起态虚拟机先关电源
    //    关机接口只提交请求，HCI 后台异步断电；若不等其真正停止就下发删除，
    //    会被拒绝（「正在运行的虚拟机不可删除」0x0000080404020046）。
    let powerOffRecords = [];
    let powerOffSkipped = 0;
    let vmids = preview.map(v => v.vmid);
    if (opts.powerOff && runningCount > 0) {
        powerOffRecords = await hciVm.powerOffVms(session, matched);
        const runningVmids = matched
            .filter(v => hciVm.RUNNING_STATES.includes(hciVm.vmStatus(v)))
            .map(v => hciVm.toVmid(v.vmid));
        const { ready, missing } = await hciVm.waitVmsStopped(session, runningVmids);
        powerOffSkipped = missing.length;
        // 超时仍运行的虚拟机不参与删除（本就非运行态的虚拟机无需等待，照常删除）
        const readySet = new Set(ready);
        vmids = preview.map(v => v.vmid).filter(id => !runningVmids.includes(id) || readySet.has(id));
        if (missing.length > 0) {
            log.warn(`[残留VM清理] ${envIp} 关机超时未就绪 ${missing.length} 台，跳过删除`);
        }
    }

    // 2) 批量删除（进入回收站）——仅删除已确认停止（或本就非运行态）的虚拟机
    let deletedCount = 0;
    try {
        deletedCount = await hciVm.deleteVms(session, vmids);
    } catch (err) {
        log.error(`[残留VM清理] 删除失败 ${envIp}: ${err.message}`);
        return {
            ...base,
            status: 'failed',
            error: `删除失败: ${err.message}`,
            matched_count: matched.length,
            power_off: powerOffRecords,
            power_off_skipped: powerOffSkipped,
            vms: preview
        };
    }

    // 3) 需要时从回收站彻底清除
    //    删除接口只提交请求，HCI 后台异步把虚拟机挪入回收站；若不等其真正进入回收站
    //    就擦除，会用不存在的 devid 触发大量失败。故先轮询等待，再对已就绪的擦除。
    let purgedCount = 0;
    let purgeError = null;
    let purgeSkipped = 0;
    if (opts.purge) {
        try {
            const { ready, missing } = await hciVm.waitVmsInRecycleBin(session, vmids);
            purgeSkipped = missing.length;
            if (ready.length > 0) {
                purgedCount = await hciVm.clearRecycleBin(session, ready, { erase: !!opts.erase });
            }
            if (missing.length > 0) {
                log.warn(`[残留VM清理] ${envIp} 回收站未就绪跳过 ${missing.length} 台（超时未进入回收站）`);
            }
        } catch (err) {
            log.warn(`[残留VM清理] 回收站擦除失败 ${envIp}: ${err.message}`);
            purgeError = err.message;
        }
    }

    return {
        ...base,
        status: 'success',
        matched_count: matched.length,
        deleted_count: deletedCount,
        purged_count: purgedCount,
        purge_skipped: purgeSkipped,
        purge_error: purgeError,
        power_off: powerOffRecords,
        power_off_skipped: powerOffSkipped,
        vms: preview
    };
}

// ==================== 残留虚拟机清理 ====================
router.post('/api/batch-ops/vm-clean', async (req, res) => {
    try {
        const {
            env_ips,
            vm_names,
            group = ''
        } = req.body;

        // 兼容 Boolean 与 URL/字符串传参（"true"/"1"），避免字符串被误判为真值
        const toBool = v => v === true || v === 'true' || v === '1';
        const exact = toBool(req.body.exact);
        const power_off = req.body.power_off === undefined ? true : toBool(req.body.power_off);
        const purge = toBool(req.body.purge);
        const erase = toBool(req.body.erase);
        const confirm = toBool(req.body.confirm);

        if (!env_ips || !Array.isArray(env_ips) || env_ips.length === 0) {
            return res.status(400).json({ error: '请选择至少一个环境' });
        }
        if (!vm_names || !Array.isArray(vm_names) || vm_names.length === 0) {
            return res.status(400).json({ error: '请输入至少一个虚拟机名称' });
        }

        const keywords = vm_names.map(n => String(n).trim()).filter(Boolean);
        if (keywords.length === 0) {
            return res.status(400).json({ error: '虚拟机名称不能为空' });
        }

        log.info(`[残留VM清理] ${confirm ? '执行' : '预览'} 环境=${env_ips.join(',')} 名称=${keywords.join('|')} 精确=${exact} 分组=${group || '-'} 关机=${power_off} 清除=${purge}`);

        const opts = { keywords, exact, group, powerOff: power_off, purge, erase, confirm };

        const results = [];
        for (const envIp of env_ips) {
            try {
                results.push(await cleanOneEnv(envIp, opts));
            } catch (err) {
                log.error(`[残留VM清理] 处理环境异常 ${envIp}: ${err.message}`);
                results.push({ env_ip: envIp, status: 'failed', error: err.message });
            }
        }

        const totalMatched = results.reduce((s, r) => s + (r.matched_count || 0), 0);
        const totalDeleted = results.reduce((s, r) => s + (r.deleted_count || 0), 0);
        const totalPurged = results.reduce((s, r) => s + (r.purged_count || 0), 0);
        const totalSkipped = results.reduce((s, r) => s + (r.purge_skipped || 0), 0);
        const totalPowerOffSkipped = results.reduce((s, r) => s + (r.power_off_skipped || 0), 0);
        const failedCount = results.filter(r => r.status === 'failed').length;

        log.info(`[残留VM清理] 完成 matched=${totalMatched} deleted=${totalDeleted} purged=${totalPurged} purge_skipped=${totalSkipped} power_off_skipped=${totalPowerOffSkipped} failed_env=${failedCount}`);

        res.json({
            success: true,
            mode: confirm ? 'execute' : 'preview',
            total: results.length,
            matched_count: totalMatched,
            deleted_count: totalDeleted,
            failed_count: failedCount,
            results
        });
    } catch (error) {
        log.error('[残留VM清理] 异常:', error.message);
        res.status(500).json({ error: error.message });
    }
});

module.exports = { router };
