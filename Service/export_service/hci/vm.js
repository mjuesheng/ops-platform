/**
 * HCI 虚拟机操作模块（vAPI 薄封装）
 *
 * 对应 e-cloud Python 客户端 hci.pp.client.sf.acloud.compute.vm / biz_reliable.recycle_bin，
 * 路径均取自 hci/smg/wrapper_6i11i1/vapi/{vm_operate,cluster/cluster,recycle_bin}.py：
 *   - 列表:  GET  /vapi/extjs/cluster/vms                {group_type, snode}
 *   - 删除:  POST /vapi/extjs/cluster/vm/delete_vms      {vms: 'id,id', diskremain}
 *   - 关机:  POST /vapi/extjs/cluster/vm/{vmid}/status/stop
 *   - 恢复:  POST /vapi/extjs/cluster/vm/{vmid}/status/resume
 *   - 擦除:  POST /vapi/extjs/cluster/recyclebin/clear   {devids: 'id,id', delbackup, is_erase}
 */

const { HciSession } = require('./client');
const config = require('../../../config');
const logger = require('../../utils/logger');
const log = logger.createLogger('hci');

// HCI 批量删除接口单次上限
const BATCH_SIZE = 100;
// 需要先关闭电源的电源状态（stopped / lost 等无需关机）
const RUNNING_STATES = ['running', 'starting', 'stoping', 'suspend'];

/**
 * 取虚拟机电源状态，兼容 status / running 两种字段
 * @param {object} vm
 * @returns {string}
 */
function vmStatus(vm) {
    const status = vm && vm.status;
    if (status) return String(status);
    return vm && vm.running ? 'running' : 'stopped';
}

/**
 * vmid 在列表接口里是 int（可能带尾部 L），统一转成字符串 id
 */
function toVmid(value) {
    return value === null || value === undefined ? null : String(value).replace(/L$/, '');
}

/**
 * 名称与任一关键词匹配即算命中（exact=true 时精确相等）
 * @param {string} name
 * @param {string[]} keywords
 * @param {boolean} exact
 */
function matchName(name, keywords, exact) {
    if (name === null || name === undefined) return false;
    for (const kw of keywords) {
        if (exact ? name === kw : name.includes(kw)) return true;
    }
    return false;
}

/**
 * 登录并返回会话
 * @param {string} clusterIp
 * @param {string} user - 前台登录用户名（来自 products.yaml front_user）
 * @param {string} password - 裸密码（不加 sangfornetwork 后缀）
 * @returns {Promise<HciSession>}
 */
async function login(clusterIp, user, password) {
    const session = HciSession.getSession(clusterIp, user, password);
    await session.login();
    return session;
}

/**
 * 解析列表响应，提取虚拟机数组；结构无法识别时返回 null
 * @param {*} result
 * @returns {Array|null}
 */
function parseVmList(result) {
    const data = result && result.data;
    if (Array.isArray(data)) return data;
    // 兼容 group 结构：data 可能是 { group: [...] } 或 { list: [...] } / { vms: [...] }
    if (data && Array.isArray(data.list)) return data.list;
    if (data && Array.isArray(data.vms)) return data.vms;
    if (Array.isArray(result)) return result;
    return null;
}

/**
 * 拉取全部虚拟机列表
 *
 * 会话票据在服务端过期时，HCI 可能返回 success=1 但 data 为空，与「真的没有虚拟机」
 * 无法区分；此时静默返回 [] 会让预览显示命中 0，因此空列表会重登一次复取，
 * 仍为空才认为是真实空列表。结构异常则直接抛错，避免把故障伪装成空结果。
 * @param {HciSession} session
 * @param {boolean} [allowRetry=true] - 空列表时是否允许重登复取一次
 * @returns {Promise<Array>} 虚拟机对象数组
 */
async function listVms(session, allowRetry = true) {
    const url = `https://${session.ip}/vapi/extjs/cluster/vms`;
    const result = await session.get(url);
    const vms = parseVmList(result);

    if (vms === null) {
        log.warn(`[HCI-VM] 列表返回结构异常: ${JSON.stringify(result).slice(0, 200)}`);
        throw new Error(`虚拟机列表返回结构异常: ${JSON.stringify(result).slice(0, 120)}`);
    }

    // 空列表可能是会话静默失效，重登一次复取
    if (vms.length === 0 && allowRetry) {
        log.warn(`[HCI-VM] 列表为空，重登复取一次: ${session.ip}`);
        HciSession.invalidate(session.ip, session.user);
        await session.login();
        return listVms(session, false);
    }

    return vms;
}

/**
 * 按名称（+分组）过滤虚拟机
 * @param {Array} allVms
 * @param {string[]} keywords
 * @param {boolean} exact
 * @param {string} [group]
 * @returns {Array}
 */
function filterVms(allVms, keywords, exact, group) {
    return allVms.filter(vm => {
        if (!matchName(vm.name, keywords, exact)) return false;
        if (group && vm.groupname !== group) return false;
        return true;
    });
}

/**
 * 对处于开机/挂起状态的虚拟机逐台关闭电源
 * 挂起(suspend) 需先 resume 恢复再 stop，否则 vm_stop 后仍保持 suspend
 * @param {HciSession} session
 * @param {Array} vms
 * @returns {Promise<Array>} 处理记录 [{ name, vmid, ok, error }]
 */
async function powerOffVms(session, vms) {
    const records = [];
    for (const vm of vms) {
        const status = vmStatus(vm);
        if (!RUNNING_STATES.includes(status)) continue;
        const name = vm.name;
        const vmid = toVmid(vm.vmid);
        try {
            if (status === 'suspend') {
                await session.post(`https://${session.ip}/vapi/extjs/cluster/vm/${vmid}/status/resume`, '');
            }
            await session.post(`https://${session.ip}/vapi/extjs/cluster/vm/${vmid}/status/stop`, '');
            records.push({ name, vmid, ok: true, error: null });
        } catch (err) {
            log.warn(`[HCI-VM] 关机失败 ${name} (vmid=${vmid}): ${err.message}`);
            records.push({ name, vmid, ok: false, error: err.message });
        }
    }
    return records;
}

/**
 * 等待指定虚拟机全部进入关机态（轮询虚拟机列表），用于关机与删除之间的时序保障。
 * 关机接口只提交请求，HCI 后台异步断电；未等其真正停止就下发删除会被 HCI 拒绝
 * （「正在运行的虚拟机不可删除」0x0000080404020046），因此删除前必须确认已停止。
 * @param {HciSession} session
 * @param {string[]} vmids - 需要等待停止的 vmid 集合
 * @param {object} [options]
 * @param {number} [options.timeoutMs] - 最长等待毫秒数（默认取 config）
 * @param {number} [options.pollMs] - 轮询间隔毫秒数（默认取 config）
 * @returns {Promise<{ready: string[], missing: string[]}>}
 */
async function waitVmsStopped(session, vmids, options = {}) {
    const cfg = config.loadVmCleanConfig();
    const timeoutMs = options.timeoutMs || cfg.poweroff_wait_timeout_ms;
    const pollMs = options.pollMs || cfg.poweroff_poll_interval_ms;

    const pending = new Set(vmids.filter(Boolean).map(toVmid));
    const deadline = Date.now() + timeoutMs;

    while (pending.size > 0) {
        const vms = await listVms(session);
        const stateById = new Map();
        for (const vm of vms) {
            stateById.set(toVmid(vm.vmid), vmStatus(vm));
        }
        for (const id of Array.from(pending)) {
            const st = stateById.get(id);
            // 仍在运行/挂起/关机中视为未就绪；stopped/lost/deleted 等视为已就绪
            if (st !== undefined && !RUNNING_STATES.includes(st)) pending.delete(id);
        }
        if (pending.size === 0) break;
        if (Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, pollMs));
    }

    const missing = Array.from(pending);
    const ready = vmids.filter(Boolean).map(toVmid).filter(id => !pending.has(id));
    if (missing.length > 0) {
        log.warn(`[HCI-VM] 等待关机超时，未就绪: ${missing.length} 台`);
    }
    return { ready, missing };
}

/**
 * 分批删除虚拟机（每批 <=100），diskremain 默认为 1（保留磁盘）
 * @param {HciSession} session
 * @param {string[]} vmids
 * @returns {Promise<number>} 已提交删除的数量
 */
async function deleteVms(session, vmids) {
    const ids = vmids.filter(Boolean);
    if (ids.length === 0) return 0;

    let total = 0;
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        const batch = ids.slice(i, i + BATCH_SIZE);
        const params = new URLSearchParams();
        params.append('vms', batch.join(','));
        params.append('diskremain', '1');
        await session.post(`https://${session.ip}/vapi/extjs/cluster/vm/delete_vms`, params);
        total += batch.length;
    }
    return total;
}

/**
 * 从回收站彻底清除虚拟机（不可恢复）
 * @param {HciSession} session
 * @param {string[]} vmids
 * @param {object} [options]
 * @param {boolean} [options.erase=false] - is_erase: 是否擦除数据
 * @returns {Promise<number>} 已提交擦除的数量
 */
async function clearRecycleBin(session, vmids, options = {}) {
    const ids = vmids.filter(Boolean);
    if (ids.length === 0) return 0;

    let total = 0;
    for (let i = 0; i < ids.length; i += BATCH_SIZE) {
        const batch = ids.slice(i, i + BATCH_SIZE);
        const params = new URLSearchParams();
        params.append('devids', batch.join(','));
        params.append('delbackup', '1');
        params.append('is_erase', options.erase ? '1' : '0');
        await session.post(`https://${session.ip}/vapi/extjs/cluster/recyclebin/clear`, params);
        total += batch.length;
    }
    return total;
}

/**
 * 解析回收站虚拟机列表，提取 id 集合；结构无法识别时返回 null
 * 回收站列表项字段为 id / name / vmid 等，统一取字符串 id。
 * @param {*} result
 * @returns {Set<string>|null}
 */
function parseRecycleBinIds(result) {
    let list = null;
    const data = result && result.data;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.list)) list = data.list;
    else if (data && Array.isArray(data.vms)) list = data.vms;
    else if (Array.isArray(result)) list = result;
    if (list === null) return null;

    const ids = new Set();
    for (const dev of list) {
        const id = dev && (dev.id !== undefined ? dev.id : dev.vmid);
        if (id !== undefined && id !== null) ids.add(String(id).replace(/L$/, ''));
    }
    return ids;
}

/**
 * 从回收站根列表（GET /vapi/extjs/cluster/recyclebin）响应中提取虚拟机 id 集合。
 * 该接口返回每个回收站条目的对象数组，含 id/name/type，type==='vm' 为虚拟机。
 * @param {object} result
 * @returns {Set<string>|null} 无法识别结构时返回 null
 */
function parseRecycleBinEntries(result) {
    let list = null;
    const data = result && result.data;
    if (Array.isArray(data)) list = data;
    else if (Array.isArray(result)) list = result;
    if (list === null) return null;

    const ids = new Set();
    for (const dev of list) {
        if (!dev) continue;
        // 仅取虚拟机条目；type 缺省时按存在 id 处理
        if (dev.type !== undefined && dev.type !== null && dev.type !== 'vm') continue;
        const id = dev.id !== undefined ? dev.id : dev.vmid;
        if (id !== undefined && id !== null) ids.add(String(id).replace(/L$/, ''));
    }
    return ids;
}

/**
 * 判断响应是否为「该子接口不可用」的 401（主控未在线/接口未实现），
 * 与真正的会话失效区分：真正的会话失效已由会话层自动重登，
 * 这里判定为接口本身不可用时改用上级回收站接口兜底，避免误报。
 * @param {object} result
 * @returns {boolean}
 */
function isRecycleBinVmsUnavailable(result) {
    if (!result) return false;
    if (result.success === 1) return false;
    return result.status === 401 || result.status === '401';
}

/**
 * 拉取回收站中虚拟机的 id 集合。
 * 优先 GET /vapi/extjs/cluster/recyclebin/vms；该子接口在某些 HCI 版本
 * （如 7.0.0_P2）返回 401「授权失败，请检查主控是否在线！」而不可用，
 * 此时回退到上级 GET /vapi/extjs/cluster/recyclebin 解析条目。
 * @param {HciSession} session
 * @returns {Promise<Set<string>>}
 */
async function listRecycleBinVms(session) {
    const vmsPath = '/vapi/extjs/cluster/recyclebin/vms';
    const vmsUrl = `https://${session.ip}${vmsPath}`;
    const vmsResult = await session.get(vmsUrl);
    const ids = parseRecycleBinIds(vmsResult);
    if (ids !== null) return ids;

    if (isRecycleBinVmsUnavailable(vmsResult)) {
        log.info('[HCI-VM] recyclebin/vms 子接口不可用(401)，回退上级回收站接口');
        // 该端点与票据无关地恒定返回认证失败，标记后不再触发重登，避免轮询时反复重登
        if (typeof session.markNoAuthRetry === 'function') session.markNoAuthRetry(vmsPath);
        const rootUrl = `https://${session.ip}/vapi/extjs/cluster/recyclebin`;
        const rootResult = await session.get(rootUrl);
        const rootIds = parseRecycleBinEntries(rootResult);
        if (rootIds !== null) return rootIds;
        log.warn(`[HCI-VM] 回收站根列表返回结构异常: ${JSON.stringify(rootResult).slice(0, 200)}`);
        throw new Error(`回收站列表返回结构异常: ${JSON.stringify(rootResult).slice(0, 120)}`);
    }

    log.warn(`[HCI-VM] 回收站列表返回结构异常: ${JSON.stringify(vmsResult).slice(0, 200)}`);
    throw new Error(`回收站列表返回结构异常: ${JSON.stringify(vmsResult).slice(0, 120)}`);
}

/**
 * 解析回收站等待的最长超时（毫秒），随待入站台数动态放宽。
 * HCI 删除接口仅提交请求，后台异步把虚拟机挪入回收站，台数越多入站越慢；
 * 固定 60s 会让大批量清理在未就绪时整体跳过（实测 383 台 60s 内一台未入站）。
 * 公式：min(上限, 基础 + 台数 × 每台追加)。
 * @param {number} count - 待等待的虚拟机台数
 * @param {object} [cfg] - 已加载的 vm_clean 配置，缺省时自行加载
 * @returns {number}
 */
function resolveRecycleBinTimeoutMs(count, cfg) {
    const c = cfg || config.loadVmCleanConfig();
    const base = c.recyclebin_wait_timeout_ms;
    const perVm = c.recyclebin_wait_per_vm_ms;
    const max = c.recyclebin_wait_max_timeout_ms;
    if (!perVm || !max || max <= base) return base;
    return Math.min(max, base + Math.max(0, count) * perVm);
}

/**
 * 等待指定虚拟机全部进入回收站（轮询回收站列表），用于删除与彻底清除之间的时序保障。
 * 删除接口只提交请求，HCI 后台异步入回收站；未入回收站就擦除会产生大量失败，
 * 因此彻底清除前必须确认 devid 已可见。
 * @param {HciSession} session
 * @param {string[]} vmids
 * @param {object} [options]
 * @param {number} [options.timeoutMs] - 最长等待毫秒数（默认按台数动态放宽）
 * @param {number} [options.pollMs] - 轮询间隔毫秒数（默认取 config）
 * @returns {Promise<{ready: string[], missing: string[]}>}
 */
async function waitVmsInRecycleBin(session, vmids, options = {}) {
    const cfg = config.loadVmCleanConfig();
    const ids = vmids.filter(Boolean).map(toVmid);
    const timeoutMs = options.timeoutMs || resolveRecycleBinTimeoutMs(ids.length, cfg);
    const pollMs = options.pollMs || cfg.recyclebin_poll_interval_ms;

    const pending = new Set(ids);
    const deadline = Date.now() + timeoutMs;

    while (pending.size > 0) {
        const inBin = await listRecycleBinVms(session);
        for (const id of Array.from(pending)) {
            if (inBin.has(id)) pending.delete(id);
        }
        if (pending.size === 0) break;
        if (Date.now() >= deadline) break;
        await new Promise(resolve => setTimeout(resolve, pollMs));
    }

    const missing = Array.from(pending);
    const ready = ids.filter(id => !pending.has(id));
    if (missing.length > 0) {
        log.warn(`[HCI-VM] 等待回收站超时(${Math.round(timeoutMs / 1000)}s)，未就绪: ${missing.length} 台`);
    }
    return { ready, missing };
}

module.exports = {
    login,
    listVms,
    parseVmList,
    filterVms,
    powerOffVms,
    waitVmsStopped,
    deleteVms,
    clearRecycleBin,
    listRecycleBinVms,
    waitVmsInRecycleBin,
    resolveRecycleBinTimeoutMs,
    parseRecycleBinIds,
    parseRecycleBinEntries,
    isRecycleBinVmsUnavailable,
    vmStatus,
    toVmid,
    matchName,
    BATCH_SIZE,
    RUNNING_STATES
};
