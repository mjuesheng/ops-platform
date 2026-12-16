/**
 * 监控组件远程安装器
 * 通过 SSH 上传并启动 node_exporter / process_exporter
 */

const path = require('path');
const fs = require('fs');
const ssh = require('./ssh');
const targets = require('./targets');
const logger = require('../../utils/logger');
const log = logger.createLogger('installer');
const config = require('../../../config');

// exporter 文件在 dfx-ops-console 项目目录下的路径（按架构分类）
const EXPORTER_HOST_DIR = path.join(__dirname, '../../../exporters');
const EXPORTER_BY_ARCH = {
    'x86_64':  path.join(EXPORTER_HOST_DIR, 'node_exporter_x86_64', 'node_exporter'),
    'aarch64': path.join(EXPORTER_HOST_DIR, 'node_exporter_aarch64', 'node_exporter'),
    'arm64':   path.join(EXPORTER_HOST_DIR, 'node_exporter_aarch64', 'node_exporter'),
};
// process_exporter 按架构分类（与 node_exporter 保持一致）
const PROCESS_EXPORTER_BY_ARCH = {
    'x86_64':  path.join(EXPORTER_HOST_DIR, 'process_exporter', 'process_exporter'),
    'aarch64': path.join(EXPORTER_HOST_DIR, 'process_exporter_aarch64', 'process_exporter'),
    'arm64':   path.join(EXPORTER_HOST_DIR, 'process_exporter_aarch64', 'process_exporter'),
};
const PROCESS_EXPORTER_LOCAL = path.join(EXPORTER_HOST_DIR, 'process_exporter');
const PROCESS_EXPORTER_LOCAL_BIN = path.join(PROCESS_EXPORTER_LOCAL, 'process_exporter');

// 目标机器上的安装目录
const TARGET_INSTALL_DIR = config.loadMonitorConfig().exporter_install_dir || '/sf/data/local/ops_monitoring_file';
const PROCESS_EXPORTER_REMOTE = `${TARGET_INSTALL_DIR}/process_exporter`;

// systemd 服务名
const NODE_SERVICE = 'node-exporter';
const PROCESS_SERVICE = 'process-exporter';

/**
 * 根据架构选择 node_exporter 本机路径
 */
function getLocalNodeExporterPath() {
    for (const [arch, p] of Object.entries(EXPORTER_BY_ARCH)) {
        if (fs.existsSync(p)) return p;
    }
    // fallback: 尝试旧的单一路径
    const legacy = path.join(EXPORTER_HOST_DIR, 'node_exporter', 'node_exporter');
    return legacy;
}

/**
 * 确保本机 exporter 目录存在（复制解压好的二进制过来）
 */
function ensureLocalExporters() {
    if (!fs.existsSync(EXPORTER_HOST_DIR)) {
        fs.mkdirSync(EXPORTER_HOST_DIR, { recursive: true });
    }
    if (!fs.existsSync(PROCESS_EXPORTER_LOCAL)) {
        fs.mkdirSync(PROCESS_EXPORTER_LOCAL, { recursive: true });
    }
}

/**
 * 获取 exporter 本机路径
 */
function getLocalPaths() {
    ensureLocalExporters();
    return {
        nodeExporter: getLocalNodeExporterPath(),
        processExporter: PROCESS_EXPORTER_LOCAL_BIN,
        processConfig: path.join(PROCESS_EXPORTER_LOCAL, 'process-exporter')
    };
}

/**
 * 生成 node_exporter systemd 服务文件内容
 * @param {number} port - node_exporter 监听端口
 */
function makeNodeServiceFile(port = 9100) {
    return `[Unit]
Description=Node Exporter
After=network.target

[Service]
Type=simple
ExecStart=${TARGET_INSTALL_DIR}/node_exporter/node_exporter --web.listen-address=:${port}
Restart=on-failure
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target`;
}

// 包装器/解释器 comm 值：这些 comm 匹配范围太广，不能单独作为 comm 规则
const WRAPPER_COMMS_FOR_CONFIG = new Set(['supervisor', 'bash', 'sh', 'dash', 'zsh',
    'python', 'python2', 'python2.7', 'python3', 'python3.6', 'python3.7', 'python3.8',
    'perl', 'java', 'ruby', 'node', 'su', 'sudo']);

/**
 * 生成 process_exporter systemd 服务文件内容
 * @param {number} port - process_exporter 监听端口
 * @param {string[]} processNames - 进程名列表
 * @param {{commIndex: Map, cmdlineIndex: Map}|null} processInfoMap
 *   从节点读取的实际进程信息，null 时回退到推测逻辑
 */
function makeProcessServiceFile(port, processNames, processInfoMap = null) {
    const escapeYamlString = (s) => s.replace(/[\\""]/g, '\\$&');

    const validNames = processNames.filter(p => p && !p.startsWith('['));
    // 排序规则：
    // 1. 完整路径排在前面（精确匹配优先）
    // 2. 同层级内，更长/更精确的名字排在前面（如 sf_license_api 在 sf_license 之前）
    //    process_exporter 按 YAML 顺序依次匹配，cmdline 是子串匹配，
    //    较长的名字更精确，排前面可避免短名提前吃掉长名进程
    const sortedNames = [...validNames].sort((a, b) => {
        const aHasSlash = a.includes('/');
        const bHasSlash = b.includes('/');
        if (aHasSlash && !bHasSlash) return -1;
        if (!aHasSlash && bHasSlash) return 1;
        // 同层级：按短名长度降序（长名优先，更精确）
        const aShort = a.split('/').pop();
        const bShort = b.split('/').pop();
        const lenDiff = bShort.length - aShort.length;
        if (lenDiff !== 0) return lenDiff;
        return a.localeCompare(b);
    });
    const COMM_MAX_LEN = 15;

    // 构建已配置进程的短名集合（用于检测 .sh 脚本与实际进程名重复）
    const configuredShortNames = new Set(sortedNames.map(n => n.split('/').pop().toLowerCase()));

    const nameList = sortedNames.flatMap(p => {
        const shortName = p.split('/').pop();
        const hasPath = p.includes('/');
        const rules = [];

        if (processInfoMap) {
            // 使用从节点读取的实际值
            const actualInfo = findActualProcessInfo(p, shortName, processInfoMap);
            if (actualInfo) {
                // 判断实际 comm 是否是包装器/解释器（如 supervisor、java、python、bash）
                // 这些 comm 匹配范围太广，不能单独作为 comm 规则
                const isWrapperComm = WRAPPER_COMMS_FOR_CONFIG.has(actualInfo.comm.toLowerCase());
                // 实际匹配的短名（.sh 重试后可能不同于 shortName，如 vn-ccp-start.sh → vn-ccp）
                const matchedName = actualInfo._matchedName || shortName;

                // 如果匹配名与配置短名不同，且匹配名已被其他配置进程覆盖，则跳过
                // 如 vn-lcp-start.sh 匹配到 vn-lcp，而 vn-lcp 也在配置列表中，
                // vn-lcp 的规则已经覆盖了该进程，再生成 vn-lcp-start.sh 规则会冲突
                if (matchedName.toLowerCase() !== shortName.toLowerCase() &&
                    configuredShortNames.has(matchedName.toLowerCase())) {
                    return rules; // 跳过，由已配置的 matchedName 进程覆盖
                }

                if (isWrapperComm) {
                    // 包装器进程：不能用 comm 匹配（太宽泛），只用 cmdline 匹配
                    // 只使用完整路径/exe，不使用 "/短名" 子串（避免误匹配 supervisor 等）
                    if (hasPath) {
                        rules.push(`    - name: "${escapeYamlString(p)}"
      cmdline:
        - "${escapeYamlString(p)}"`);
                    } else if (actualInfo.exe) {
                        rules.push(`    - name: "${escapeYamlString(p)}"
      cmdline:
        - "${escapeYamlString(actualInfo.exe)}"`);
                    } else {
                        rules.push(`    - name: "${escapeYamlString(p)}"
      cmdline:
        - "${escapeYamlString(matchedName)}"`);
                    }
                } else {
                    // 正常进程：comm 可以精确匹配
                    // 规则1：comm 匹配（使用实际 comm 值）
                    rules.push(`    - name: "${escapeYamlString(p)}"
      comm:
        - "${escapeYamlString(actualInfo.comm)}"`);

                    // 规则2：截断 comm + cmdline（短名>15字符时 comm 被内核截断）
                    // AND 关系：cmdline 确保不误匹配 wrapper 的 cmdline 参数
                    if (shortName.length > COMM_MAX_LEN) {
                        if (hasPath) {
                            rules.push(`    - name: "${escapeYamlString(p)}"
      comm:
        - "${escapeYamlString(actualInfo.comm)}"
      cmdline:
        - "${escapeYamlString(p)}"
        - "/${escapeYamlString(matchedName)}"`);
                        } else {
                            rules.push(`    - name: "${escapeYamlString(p)}"
      comm:
        - "${escapeYamlString(actualInfo.comm)}"
      cmdline:
        - "${escapeYamlString(matchedName)}"
        - "/${escapeYamlString(matchedName)}"`);
                        }
                    }

                    // 规则3 已移除：不再单独使用 cmdline 匹配
                    // 原因：process-exporter 的 cmdline 是子串匹配，
                    // supervisor 的 -w 参数包含业务进程路径（如 sf_license_env），
                    // 任何 cmdline 子串规则都会误匹配 supervisor 及其子进程。
                    // 正常进程靠 comm 规则（规则1）精确匹配即可，
                    // wrapper 场景由 children 机制兜底（父进程匹配后子进程自动归组）。
                }

                return rules;
            }
            // 进程未在节点上找到，回退到推测逻辑
        }

        // 推测逻辑（processInfoMap 不可用或进程未找到时的 fallback）
        const commTruncated = shortName.length > COMM_MAX_LEN ? shortName.substring(0, COMM_MAX_LEN) : null;

        if (hasPath) {
            rules.push(`    - name: "${escapeYamlString(p)}"
      comm:
        - "${escapeYamlString(shortName)}"`);
            if (commTruncated) {
                rules.push(`    - name: "${escapeYamlString(p)}"
      comm:
        - "${escapeYamlString(commTruncated)}"
      cmdline:
        - "${escapeYamlString(p)}"`);
            }
        } else {
            rules.push(`    - name: "${escapeYamlString(p)}"
      comm:
        - "${escapeYamlString(shortName)}"`);
            if (commTruncated) {
                rules.push(`    - name: "${escapeYamlString(p)}"
      comm:
        - "${escapeYamlString(commTruncated)}"`);
            }
            // 推测逻辑中不再生成 exe+cmdline 规则
            // 原因同规则3：cmdline 子串匹配会误匹配 supervisor 进程
        }
        return rules;
    }).join('\n');

    const configYaml = `process_names:
${nameList}
`;
    return {
        service: `[Unit]
Description=Process Exporter
After=network.target

[Service]
Type=simple
ExecStart=${TARGET_INSTALL_DIR}/process_exporter/process_exporter --web.listen-address=:${port} --config.path ${TARGET_INSTALL_DIR}/process_exporter/config.yml
Restart=on-failure
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target`,
        config: configYaml
    };
}

/**
 * 从 processInfoMap 中查找配置进程对应的实际进程信息
 * processInfoMap 结构：{ commIndex: Map<comm_lowercase, [{comm, exe, cmdline}]>,
 *                          cmdlineIndex: Map<cmdline_first_word_lowercase, [{comm, exe, cmdline}]> }
 * @param {string} processName - 配置的进程名（可能含完整路径）
 * @param {string} shortName - 进程短名（不含路径）
 * @param {{commIndex: Map, cmdlineIndex: Map}} processInfoMap
 * @returns {{comm: string, exe: string, cmdline: string}|null}
 */
function findActualProcessInfo(processName, shortName, processInfoMap) {
    const { commIndex, cmdlineIndex } = processInfoMap;
    // 不作为 comm 匹配值的进程名（包装器/解释器，comm 不会是被监控的目标进程）
    const WRAPPER_COMMS = new Set(['supervisor', 'bash', 'sh', 'dash', 'zsh',
        'python', 'python2', 'python2.7', 'python3', 'python3.6', 'python3.7', 'python3.8',
        'perl', 'java', 'ruby', 'node', 'su', 'sudo']);

    // 辅助：附加 matchedName 标记（.sh 重试时实际匹配名可能不同于 shortName）
    const withMatchedName = (entry, matchedName) => {
        entry._matchedName = matchedName;
        return entry;
    };

    // 1. 按 cmdline 首词精确查找（最精确：区分截断 comm 无法区分的进程）
    //    如 vn-operation-agent-rpc 和 vn-operation-agent-api 截断后都是 vn-operation-ag，
    //    但 cmdline 首词分别是 vn-operation-agent-rpc 和 vn-operation-agent-api
    const byCmdline = cmdlineIndex.get(shortName.toLowerCase());
    if (byCmdline && byCmdline.length > 0) {
        // 优先找 comm 与短名匹配的（这才是目标进程本身）
        const exactMatch = byCmdline.find(e => e.comm.toLowerCase() === shortName.toLowerCase());
        if (exactMatch) return withMatchedName(exactMatch, shortName);
        // 其次找 comm 不是包装器的
        const nonWrapper = byCmdline.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()));
        if (nonWrapper) return withMatchedName(nonWrapper, shortName);
        // 全是包装器时不返回（继续后续步骤查找实际进程），如 vn-ccp-start.sh 匹配到 supervisor，
        // 但 supervisor 不是目标进程，需要通过 .sh 重试逻辑找 vn-ccp
    }

    // 2. 按短名精确查找 comm（短名 ≤ 15 字符时有效）
    const byShortComm = commIndex.get(shortName.toLowerCase());
    if (byShortComm && byShortComm.length > 0) {
        const nonWrapper = byShortComm.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()));
        if (nonWrapper) return withMatchedName(nonWrapper, shortName);
        // comm 就是目标进程名本身，返回它
        return withMatchedName(byShortComm[0], shortName);
    }

    // 3. 短名 > 15 字符时，尝试截断版本查找 comm
    if (shortName.length > 15) {
        const truncated = shortName.substring(0, 15).toLowerCase();
        const byTruncated = commIndex.get(truncated);
        if (byTruncated && byTruncated.length > 0) {
            // 优先选 cmdline 包含完整短名的（区分同截断 comm 的不同进程）
            const byCmdlineMatch = byTruncated.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()) && e.cmdline.toLowerCase().includes(shortName.toLowerCase()));
            if (byCmdlineMatch) return withMatchedName(byCmdlineMatch, shortName);
            const nonWrapper = byTruncated.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()));
            if (nonWrapper) return withMatchedName(nonWrapper, shortName);
            return withMatchedName(byTruncated[0], shortName);
        }
    }

    // 5. .sh 后缀重试：配置名如 vn-ccp-start.sh，但实际进程是 vn-ccp（去掉 -start.sh）
    if (shortName.endsWith('.sh')) {
        const noSh = shortName.slice(0, -3).toLowerCase(); // vn-ccp-start.sh → vn-ccp-start
        const noShComm = commIndex.get(noSh);
        if (noShComm && noShComm.length > 0) {
            const nonWrapper = noShComm.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()));
            if (nonWrapper) return withMatchedName(nonWrapper, noSh);
        }
        const noShCmdline = cmdlineIndex.get(noSh);
        if (noShCmdline && noShCmdline.length > 0) {
            const exact = noShCmdline.find(e => e.comm.toLowerCase() === noSh);
            if (exact) return withMatchedName(exact, noSh);
            const nonWrapper = noShCmdline.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()));
            if (nonWrapper) return withMatchedName(nonWrapper, noSh);
            // 名称转换后找到包装器也算匹配
            return withMatchedName(noShCmdline[0], noSh);
        }
        // 尝试更短的名称（如 vn-ccp-start → vn-ccp）
        const lastDash = noSh.lastIndexOf('-');
        if (lastDash > 0) {
            const shorter = noSh.substring(0, lastDash); // vn-ccp
            const shorterComm = commIndex.get(shorter);
            if (shorterComm && shorterComm.length > 0) {
                const nonWrapper = shorterComm.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()));
                if (nonWrapper) return withMatchedName(nonWrapper, shorter);
            }
            const shorterCmdline = cmdlineIndex.get(shorter);
            if (shorterCmdline && shorterCmdline.length > 0) {
                const exact = shorterCmdline.find(e => e.comm.toLowerCase() === shorter);
                if (exact) return withMatchedName(exact, shorter);
                const nonWrapper = shorterCmdline.find(e => !WRAPPER_COMMS.has(e.comm.toLowerCase()));
                if (nonWrapper) return withMatchedName(nonWrapper, shorter);
                // cmdIndex 只找到包装器进程（如 java），仍返回——
                // .sh 名称转换后找到的就是目标进程的包装器，cmdline 规则可以匹配
                return withMatchedName(shorterCmdline[0], shorter);
            }
        }
    }

    // 6. 完整路径进程：在 exe 或 cmdline 中查找包含完整路径的进程
    if (processName.includes('/')) {
        for (const [, entries] of commIndex) {
            for (const info of entries) {
                if (WRAPPER_COMMS.has(info.comm.toLowerCase())) continue;
                if (info.exe && info.exe.includes(processName)) return withMatchedName(info, shortName);
                if (info.cmdline && info.cmdline.includes(processName)) return withMatchedName(info, shortName);
            }
        }
    }

    // 7. 在 cmdline 中查找首词包含短名的进程（如 supervisor -w /path/to/shortName）
    for (const [, entries] of cmdlineIndex) {
        for (const info of entries) {
            if (WRAPPER_COMMS.has(info.comm.toLowerCase())) continue;
            if (info.cmdline && info.cmdline.includes(shortName)) return withMatchedName(info, shortName);
        }
    }

    return null;
}

/**
 * 安装并启动 node_exporter 到目标机器
 * @param {string} host - 目标 IP
 * @param {string} user - SSH 用户
 * @param {string} password - SSH 密码
 * @param {number} port - SSH 端口
 * @param {string} product - 产品类型 (hci/scp)，用于选择端口
 * @param {string} hostCommand - SCP 容器内转发到宿主机的命令名，默认 ssh_host
 * @returns {Promise<{success: boolean, message: string}>}
 */
async function installNodeExporter(host, user, password, port = 22, product = 'hci', hostCommand = 'ssh_host') {
    const exec = (cmd, timeout = 120000) =>
        ssh.execCommandOnHost(host, user, password, cmd, port, timeout, product, hostCommand);
    const ports = config.getExporterPorts(product);
    const nodePort = ports.node;
    // 1. 检测目标机器架构，选择对应二进制
    const archResult = await exec('uname -m', 10000);
    const remoteArch = (archResult.output || '').trim();
    const localBin = EXPORTER_BY_ARCH[remoteArch] || getLocalNodeExporterPath();

    if (!fs.existsSync(localBin)) {
        return { success: false, message: `本地 node_exporter 二进制不存在(${remoteArch}): ${localBin}` };
    }

    log.info(`[安装] 开始安装 node_exporter 到 ${host} (arch=${remoteArch}, product=${product}, port=${nodePort})`);

    // 2. 测试连接
    const connTest = await exec('echo ok', 20000);
    if (connTest.code !== 0 || (connTest.output || '').trim() !== 'ok') {
        return { success: false, message: `SSH 连接失败: ${connTest.error || `连接失败 (退出码: ${connTest.code})`}` };
    }

    // SCP 的 22345 端口进入的是容器，容器里可能残留旧 exporter。
    // 容器与宿主机共享网络命名空间；如果不在安装前主动清理，旧实例会在宿主机服务启动后抢占端口，
    // 导致宿主机 exporter 启动失败，或者实际采集到的仍是容器 PID namespace 中的进程。
    if (ssh.isScpProduct(product)) {
        const killInContainer = await ssh.execCommand(
            host, user, password,
            `systemctl stop ${NODE_SERVICE} 2>/dev/null; pkill -9 -x node_exporter 2>/dev/null; true`,
            port, 10000);
        log.info(`[安装] ${host} 安装前清理容器内旧 node_exporter: code=${killInContainer.code}`);
    }

    // 3. 检查端口是否被占用
    const checkPort = await exec(`netstat -apn|grep :${nodePort} |grep LISTEN`, 15000);
    if (checkPort.code === 0 && checkPort.output) {
        // SCP：若端口已被「宿主机自身」的 node-exporter 占用，说明已是目标状态，直接复用，避免误杀重启。
        let hostOwnedReusable = false;
        if (ssh.isScpProduct(product)) {
            const ownerCheck = await exec(
                `pid=$(ss -tlnp 2>/dev/null | grep ':${nodePort} ' | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2); ` +
                `if [ -n "$pid" ] && [ -d /proc/$pid ]; then ` +
                `[ "$(readlink /proc/1/ns/pid)" = "$(readlink /proc/$pid/ns/pid)" ] && echo HOST || echo NOT_HOST; ` +
                `else echo NO_PID; fi`,
                10000);
            const owner = (ownerCheck.output || '').trim().split('\n').pop().trim();
            hostOwnedReusable = owner === 'HOST';
            log.info(`[安装] ${host}:${nodePort} 端口占用归属检查: ${owner}（hostOwnedReusable=${hostOwnedReusable}）`);
        }

        if (hostOwnedReusable) {
            log.info(`[安装] ${host}:${nodePort} 已由宿主机 node_exporter 监听，跳过重新安装`);
            return { success: true, message: `node_exporter 已在宿主机运行，端口 ${nodePort}` };
        }

        // 否则：端口被容器内实例或异常进程占用，停止后按全新安装流程重装
        log.info(`[安装] ${host}:${nodePort} 端口已被占用，尝试停止已有进程`);
        await exec(`systemctl stop ${NODE_SERVICE} 2>/dev/null; true`, 5000);
        await exec(
            `ps -ef|grep node_exporter|grep -v grep|awk '{print $2}'|xargs kill -9 2>/dev/null; true`, 10000);
        if (ssh.isScpProduct(product)) {
            // 容器内可能也有旧 node_exporter 占用同一端口，一并通过容器会话清理
            const killInContainer = await ssh.execCommand(
                host, user, password,
                `systemctl stop ${NODE_SERVICE} 2>/dev/null; pkill -9 -x node_exporter 2>/dev/null; true`,
                port, 10000);
            log.info(`[安装] ${host} 清理容器内旧 node_exporter: code=${killInContainer.code}`);
        }
    }

    // 4. 创建目标目录
    await exec(`mkdir -p ${TARGET_INSTALL_DIR}/node_exporter`, 10000);
    await exec(`mkdir -p ${TARGET_INSTALL_DIR}/process_exporter`, 10000);

    // 5. 上传对应架构的二进制
    log.info(`[安装] 上传 node_exporter(${localBin}) 到 ${host}`);
    const uploadResult = await ssh.uploadFile(host, user, password,
        localBin,
        `${TARGET_INSTALL_DIR}/node_exporter/node_exporter`,
        port, 120000);
    if (uploadResult.code !== 0) {
        return { success: false, message: `上传失败: ${uploadResult.error}` };
    }

    // 6. 设置权限
    await exec(`chmod +x ${TARGET_INSTALL_DIR}/node_exporter/node_exporter`, 5000);

    // 7. 写入 systemd 服务文件
    const serviceContent = makeNodeServiceFile(nodePort);
    const serviceB64 = Buffer.from(serviceContent).toString('base64');
    await exec(
        `echo '${serviceB64}' | base64 -d > /etc/systemd/system/${NODE_SERVICE}.service`,
        10000);

    // 8. 放通防火墙端口（目标机有严格 INPUT DROP 策略，使用 grep 精确检查避免 iptables -C 失效；
    // 正则用单引号包裹 'dpt:PORT( |$)' ，$ 不被 bash 展开，端口号精确匹配不会误判）
    // getExporterPorts 返回的是 { node, process }；此前解构成 processPort，
    // 拿到的是 undefined → 循环第二轮执行 `--dport undefined` 被判非法，
    // process_exporter 的端口永远拿不到 ACCEPT 规则（严格 INPUT DROP 的机器外部抓不到进程指标）
    const { process: processPort } = config.getExporterPorts(product);
    await exec(
        `for port in ${nodePort} ${processPort}; do iptables -L INPUT -n --line-numbers | grep -qE 'dpt:'$port'( |$)' || iptables -I INPUT 1 -p tcp --dport $port -j ACCEPT; done`,
        10000);

    // 9. 重载 systemd 并启动
    await exec(`systemctl daemon-reload`, 5000);
    const startResult = await exec(
        `systemctl enable ${NODE_SERVICE} && systemctl restart ${NODE_SERVICE}`, 10000);

    // 10. 验证启动
    await new Promise(r => setTimeout(r, 2000));
    const checkProc = await exec(`ps -ef|grep node_exporter|grep -v grep`, 5000);
    if (!checkProc.output) {
        log.error(`[安装] ${host} node_exporter 进程未找到`);
        // 获取详细的错误信息
        const errorLog = await exec(
            `journalctl -u ${NODE_SERVICE} -n 10 --no-pager 2>/dev/null | grep -i "error\|failed\|panic" | tail -3`, 10000);
        const errorMsg = errorLog.output || 'node_exporter 进程未运行';
        return { success: false, message: `node_exporter 启动失败: ${errorMsg}` };
    }

    // 11. 验证端口
    const verifyPort = await exec(`netstat -apn|grep :${nodePort}|grep LISTEN`, 5000);
    if (!verifyPort.output) {
        log.error(`[安装] ${host}:${nodePort} 端口未监听`);
        return { success: false, message: `node_exporter 启动但端口 ${nodePort} 未监听` };
    }

    log.info(`[安装] node_exporter 安装并启动成功 ${host}:${nodePort}`);
    return { success: true, message: `node_exporter 已安装到 ${host}:${nodePort}` };
}

/**
 * 安装并启动 process_exporter 到目标机器
 * @param {string} host - 目标 IP
 * @param {string} user - SSH 用户
 * @param {string} password - SSH 密码
 * @param {number} port - SSH 端口
 * @param {string[]} processNames - 要监控的进程名称列表
 * @param {string} product - 产品类型 (hci/scp)，用于选择端口
 * @param {string} hostCommand - SCP 容器内转发到宿主机的命令名，默认 ssh_host
 * @returns {Promise<{success: boolean, message: string}>}
 */
async function installProcessExporter(host, user, password, port = 22, processNames = [], product = 'hci', hostCommand = 'ssh_host') {
    const exec = (cmd, timeout = 120000) =>
        ssh.execCommandOnHost(host, user, password, cmd, port, timeout, product, hostCommand);
    // 即使没有配置监控进程，也安装 process_exporter（用默认空配置）
    const ports = config.getExporterPorts(product);
    const processPort = ports.process;
    log.info(`[安装] 开始安装 process_exporter 到 ${host}，product=${product}，port=${processPort}，进程: ${processNames.length > 0 ? processNames.join(',') : '(默认空配置)'}`);

    // 探测目标机器架构与已部署的二进制，决定是否需要上传二进制
    const archResult = await exec('uname -m', 10000);
    const remoteArch = (archResult.output || '').trim();
    const localBin = PROCESS_EXPORTER_BY_ARCH[remoteArch];
    if (!localBin || !fs.existsSync(localBin)) {
        return { success: false, message: `本地 process_exporter 二进制不存在(arch=${remoteArch})` };
    }

    // SCP 的 22345 端口进入的是容器，容器里可能残留旧 exporter。
    // 宿主机与容器共享网络命名空间，必须先清掉容器内同名进程，否则宿主机服务会被端口占用而无法启动，
    // 或在启动竞争中被容器旧进程抢先监听，最终采集到容器 PID namespace 的进程。
    if (ssh.isScpProduct(product)) {
        const killInContainer = await ssh.execCommand(
            host, user, password,
            `systemctl stop ${PROCESS_SERVICE} 2>/dev/null; pkill -9 -x process_exporter 2>/dev/null; true`,
            port, 10000);
        log.info(`[安装] ${host} 安装前清理容器内旧 process_exporter: code=${killInContainer.code}`);
    }

    // 1. 检查端口与已有 exporter 状态
    //    - 端口空闲：全新安装
    //    - 端口占用 + /metrics 200：已有可用 exporter，仅更新 config.yml 并重启服务（保留现有二进制）
    //    - 端口占用 + /metrics 非 200：旧 exporter 不可用，停止后按全新安装流程重装
    let reuseExisting = false;
    const checkPortCmd = await exec(`netstat -apn|grep :${processPort} |grep LISTEN`, 10000);
    if (checkPortCmd.code === 0 && checkPortCmd.output) {
        const probeCmd = await exec(
            `curl -s -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:${processPort}/metrics`, 8000);
        const httpCode = (probeCmd.output || '').trim();

        // SCP：容器与宿主机共享 net namespace，端口在监听 + HTTP 200 可能是「容器里的 exporter」。
        // 必须确认该端口对应的进程属于宿主机 PID namespace，才允许复用；
        // 否则按全新安装处理，并清掉容器里占用端口的旧实例，让宿主机能接管端口。
        let isHostOwned = true;
        if (ssh.isScpProduct(product)) {
            const ownerCheck = await exec(
                `pid=$(ss -tlnp 2>/dev/null | grep ':${processPort} ' | grep -oE 'pid=[0-9]+' | head -1 | cut -d= -f2); ` +
                `if [ -n "$pid" ] && [ -d /proc/$pid ]; then ` +
                `[ "$(readlink /proc/1/ns/pid)" = "$(readlink /proc/$pid/ns/pid)" ] && echo HOST || echo NOT_HOST; ` +
                `else echo NO_PID; fi`,
                10000);
            const owner = (ownerCheck.output || '').trim().split('\n').pop().trim();
            isHostOwned = owner === 'HOST';
            log.info(`[安装] ${host}:${processPort} 端口占用归属检查: ${owner}（isHostOwned=${isHostOwned}）`);
        }

        if (httpCode === '200' && isHostOwned) {
            // 已有可用 process_exporter（通常是 HCI 平台自带的，由 process-exporter.service 或 host-agentd 守护）
            // 旧逻辑在此 return 跳过整个安装，导致保存监控配置时新进程列表无法生效。
            // 现在改为：保留现有二进制，仅刷新 config.yml + 重启 exporter，让新进程列表生效。
            log.info(`[安装] ${host}:${processPort} 已有可用 process_exporter (HTTP 200)，仅更新 config.yml 并重启服务`);
            reuseExisting = true;
        } else {
            log.info(`[安装] ${host}:${processPort} 端口被占用但不可复用 (HTTP ${httpCode || 'N/A'}, isHostOwned=${isHostOwned})，停止旧实例后重装`);
            // 宿主机侧停止（若宿主机存在该服务）
            await exec(`systemctl stop ${PROCESS_SERVICE} 2>/dev/null; true`, 5000);
            await exec(
                `ps -ef|grep process_exporter|grep -v grep|awk '{print $2}'|xargs kill -9 2>/dev/null; true`, 10000);
            // 容器侧：22345 进入的容器里可能还跑着旧的 exporter，占用同一端口。
            // 通过容器内 ssh 会话（不经 ssh_host）清理，避免宿主机端口被容器实例抢占。
            if (ssh.isScpProduct(product)) {
                const killInContainer = await ssh.execCommand(
                    host, user, password,
                    `systemctl stop ${PROCESS_SERVICE} 2>/dev/null; pkill -9 -x process_exporter 2>/dev/null; true`,
                    port, 10000);
                log.info(`[安装] ${host} 清理容器内旧 process_exporter: code=${killInContainer.code}`);
            }
        }
    }

    // 2. 上传二进制（仅在全新安装或重装路径下；复用现有 exporter 时跳过）
    if (!reuseExisting) {
        // SCP 的二进制上传走 22345 容器侧 scp，依赖父目录在容器内可见。
        // 宿主机与容器共享该挂载目录，但个别节点会出现 mkdir 与上传之间的时序/生效问题，
        // 这里在上传前显式确认目录存在，不存在则重新创建并轮询等待容器侧可见。
        const ensureDir = await exec(`mkdir -p ${PROCESS_EXPORTER_REMOTE} && test -d ${PROCESS_EXPORTER_REMOTE}`, 10000);
        if (ensureDir.code !== 0) {
            log.error(`[安装] ${host} 创建 process_exporter 目录失败: ${ensureDir.error || ensureDir.output}`);
            return { success: false, message: `创建 process_exporter 目录失败: ${ensureDir.error || ensureDir.output}` };
        }
        if (ssh.isScpProduct(product)) {
            for (let i = 0; i < 3; i++) {
                const visible = await ssh.execCommand(
                    host, user, password,
                    `test -d ${PROCESS_EXPORTER_REMOTE} && echo OK || echo MISSING`,
                    port, 5000);
                if ((visible.output || '').includes('OK')) break;
                log.warn(`[安装] ${host} process_exporter 目录在容器内尚不可见，第 ${i + 1}/3 次重试...`);
                await exec(`mkdir -p ${PROCESS_EXPORTER_REMOTE}`, 5000);
                await new Promise(r => setTimeout(r, 1000));
            }
        }
        log.info(`[安装] 上传 process_exporter 到 ${host}`);
        const uploadResult = await ssh.uploadFile(host, user, password,
            localBin,
            `${PROCESS_EXPORTER_REMOTE}/process_exporter`,
            port, 120000);
        if (uploadResult.code !== 0 || uploadResult.error) {
            log.error(`[安装] 上传 process_exporter 失败: ${uploadResult.error || 'exit ' + uploadResult.code}`);
            return { success: false, message: `上传 process_exporter 失败: ${uploadResult.error || 'exit ' + uploadResult.code}` };
        }
        await exec(`chmod +x ${PROCESS_EXPORTER_REMOTE}/process_exporter`, 5000);
    }

    // 3. 生成配置文件并写入（用 SCP 上传，进程多时 base64 内联命令行会超长导致 spawn E2BIG）
    const { config: configContent, service: serviceContent } = makeProcessServiceFile(processPort, processNames);
    await exec(`mkdir -p ${PROCESS_EXPORTER_REMOTE}`, 10000);
    const configWrite = await ssh.writeRemoteFile(host, user, password,
        `${PROCESS_EXPORTER_REMOTE}/config.yml`, configContent, port, 20000);
    if (configWrite.code !== 0) {
        return { success: false, message: `写入 config.yml 失败: ${configWrite.error || configWrite.output}` };
    }

    // 4. 写入 systemd 服务文件
    const svcB64 = Buffer.from(serviceContent).toString('base64');
    const svcWrite = await exec(
        `echo '${svcB64}' | base64 -d > /etc/systemd/system/${PROCESS_SERVICE}.service`,
        10000);
    if (svcWrite.code !== 0) {
        return { success: false, message: `写入 systemd service 失败: ${svcWrite.output}` };
    }

    // 5. 重载并启动
    await exec(
        `systemctl stop ${PROCESS_SERVICE} 2>/dev/null; pkill -9 process_exporter 2>/dev/null; true`, 5000);
    await exec(`pgrep -x process_exporter | xargs kill -9 2>/dev/null; true`, 5000);
    await exec(`systemctl daemon-reload`, 5000);
    const restartResult = await exec(
        `systemctl enable ${PROCESS_SERVICE} && systemctl restart ${PROCESS_SERVICE}`, 10000);
    if (restartResult.code !== 0) {
        return { success: false, message: `systemctl restart 失败: ${restartResult.output}` };
    }

    // 6. 验证（带重试：systemd exec → listen 有时 >5s，单次 ss 容易抓空）
    let checkProcOutput = '';
    for (let i = 0; i < 3; i++) {
        await new Promise(r => setTimeout(r, 2000));
        const checkProc = await exec(`ps -ef|grep process_exporter|grep -v grep`, 5000);
        checkProcOutput = checkProc.output || '';
        if (checkProcOutput) break;
        log.info(`[安装] ${host} process_exporter 进程未出现，第 ${i + 1}/3 次重试...`);
    }
    if (!checkProcOutput) {
        const errorLog = await exec(
            `journalctl -u ${PROCESS_SERVICE} -n 10 --no-pager 2>/dev/null | grep -i "error\|failed\|panic" | tail -3`, 10000);
        const errorMsg = errorLog.output || 'process_exporter 进程未运行';
        return { success: false, message: `process_exporter 启动失败: ${errorMsg}` };
    }

    // 端口监听检查同样重试 3 次
    let portListening = false;
    for (let i = 0; i < 3; i++) {
        const checkPort = await exec(`ss -tlnp|grep :${processPort}`, 5000);
        if (checkPort.output) { portListening = true; break; }
        log.info(`[安装] ${host}:${processPort} 端口尚未监听，第 ${i + 1}/3 次重试...`);
        await new Promise(r => setTimeout(r, 2000));
    }
    if (!portListening) {
        return { success: false, message: `process_exporter 启动后端口 ${processPort} 在 12s 内仍未监听` };
    }

    // 7. 再次补 iptables ACCEPT 规则：HCI 平台 host-agentd 在安装期间可能重置 iptables，
    // installNodeExporter 第 8 步加的 ACCEPT 可能被刷掉，此处启动成功后再补一次确保外部可达
    // 同上：返回结构是 { node, process }，此前解构的 processPort/nodePort 两个 key 都不存在，
    // nPort/pPort 全为 undefined，这次「补放通」实际什么都没做
    const { process: pPort, node: nPort } = config.getExporterPorts(product);
    await exec(
        `for port in ${nPort} ${pPort}; do iptables -L INPUT -n --line-numbers | grep -qE 'dpt:'$port'( |$)' || iptables -I INPUT 1 -p tcp --dport $port -j ACCEPT; done`,
        10000);

    log.info(`[安装] process_exporter 安装并启动成功 ${host}:${processPort}`);
    return { success: true, message: `process_exporter 已安装到 ${host}:${processPort}` };
}

/**
 * 卸载目标机器上的 exporter
 * @param {string} host - 目标 IP
 * @param {string} user - SSH 用户
 * @param {string} password - SSH 密码
 * @param {number} port - SSH 端口
 * @param {string} type - 'node' | 'process' | 'all'
 * @param {string} product - 产品类型（scp 时命令转发到宿主机）
 * @param {string} hostCommand - SCP 容器内转发到宿主机的命令名，默认 ssh_host
 */
async function uninstallExporter(host, user, password, port = 22, type = 'all', product = 'hci', hostCommand = 'ssh_host') {
    const exec = (cmd, timeout = 120000) =>
        ssh.execCommandOnHost(host, user, password, cmd, port, timeout, product, hostCommand);
    log.info(`[卸载] ${type} from ${host}`);

    /**
     * 停止单个 exporter：systemctl stop + 循环杀进程 + 状态验证
     */
    const stopExporter = async (serviceName, processPattern) => {
        // 1. 停止 systemd 服务
        await exec(
            `systemctl stop ${serviceName} 2>/dev/null; systemctl disable ${serviceName} 2>/dev/null; true`, 10000);

        // 2. 等待服务停止（最多 3 秒）
        await new Promise(r => setTimeout(r, 1000));

        // 3. 循环杀死残留进程（最多 3 次）
        for (let i = 0; i < 3; i++) {
            // 使用 pgrep 查找进程，xargs -r 只有在有结果时才执行 kill
            const killCmd = `pgrep -f "${processPattern}" | xargs -r kill -9 2>/dev/null; true`;
            await exec(killCmd, 5000);
            await new Promise(r => setTimeout(r, 500));

            // 4. 验证进程是否已停止
            const checkCmd = `pgrep -f "${processPattern}" || echo "NOT_RUNNING"`;
            const result = await exec(checkCmd, 5000);
            if (!result.output || result.output.includes('NOT_RUNNING')) {
                log.info(`[卸载] ${host} ${processPattern} 已停止`);
                return;
            }
            log.warn(`[卸载] ${host} ${processPattern} 仍运行，第 ${i + 1} 次重试...`);
        }

        // 5. 最后强制杀死一次
        await exec(`pkill -9 -f "${processPattern}" 2>/dev/null; true`, 5000);
    };

    // 6. 清理服务文件和安装目录
    const cleanupExporter = async (serviceName, installPath) => {
        await exec(`rm -f /etc/systemd/system/${serviceName}.service; rm -rf ${installPath}; true`, 10000);
    };

    if (type === 'node' || type === 'all') {
        await stopExporter(NODE_SERVICE, 'node_exporter');
        await cleanupExporter(NODE_SERVICE, `${TARGET_INSTALL_DIR}/node_exporter`);
    }

    if (type === 'process' || type === 'all') {
        await stopExporter(PROCESS_SERVICE, 'process_exporter');
        await cleanupExporter(PROCESS_SERVICE, `${TARGET_INSTALL_DIR}/process_exporter`);
    }

    await exec(`systemctl daemon-reload`, 5000);
    log.info(`[卸载] ${type} 完成 ${host}`);
    return { success: true, message: '卸载完成' };
}

/**
 * 获取目标机器上正在运行的进程列表（用于进程选择）
 * @param {string} host - 目标 IP
 * @param {string} user - SSH 用户
 * @param {number} port - SSH 端口
 * @param {string[]} processNames - 要匹配的进程名列表（可选，不传则返回全部）
 * @param {string} product - 产品类型（scp 时命令转发到宿主机）
 * @param {string} hostCommand - SCP 容器内转发到宿主机的命令名，默认 ssh_host
 * @returns {Promise<{success: boolean, processes: {name, cmdline}[], message: string}>}
 */
async function listRunningProcesses(host, user, password, port = 22, processNames = [], product = 'hci', hostCommand = 'ssh_host') {
    try {
        // 尝试多种 ps 格式，兼容不同系统
        let result = { output: '', code: 1, error: '' };
        let lastSshError = '';
        let connectedOnce = false;
        for (const cmd of [
            `ps -eo pid,ppid,args --no-headers`,
            `ps -eo pid,ppid,comm,args --no-headers`,
            `ps aux | tail -n +2`,
            `ps -ef | tail -n +2`,
        ]) {
            const r = await ssh.execCommandOnHost(host, user, password, cmd, port, 30000, product, hostCommand);
            // 记录最后一次有意义的错误（SSH 连接失败 / 鉴权失败 等）
            if (r.error) {
                lastSshError = r.error;
            }
            // code === 0 视为 SSH 通了（不论 output 是否为空）
            if (r.code === 0) connectedOnce = true;
            if (r.code === 0 && r.output && r.output.trim()) {
                result = r;
                log.info(`[进程] ${host} 使用命令 "${cmd}" 获取到 ${r.output.trim().split('\n').length} 行`);
                break;
            }
        }

        if (!result.output.trim()) {
            // 区分 SSH 不通 vs ps 真无输出
            const sshErr = (lastSshError || '').toLowerCase();
            const isConnectionError =
                !connectedOnce && (
                    sshErr.includes('connection timed out') ||
                    sshErr.includes('connection refused') ||
                    sshErr.includes('no route to host') ||
                    sshErr.includes('host unreachable') ||
                    sshErr.includes('permission denied') ||
                    sshErr.includes('publickey') ||
                    sshErr.includes('authentic') // 涵盖 authentication/Authentication
                );

            if (isConnectionError) {
                // 提取首行作为精简错误，避免把整段 stderr 暴露给前端
                const firstLine = (lastSshError.split('\n').find(l => l.trim()) || '').trim();
                log.warn(`[进程] ${host} SSH 连接失败: ${firstLine}`);
                return {
                    success: false,
                    processes: [],
                    message: `SSH 连接失败：${firstLine || '请检查节点网络/端口/凭证'}`
                };
            }

            log.warn(`[进程] ${host} SSH 已连接但所有 ps 命令均无输出`);
            return {
                success: false,
                processes: [],
                message: 'SSH 已连接，但 ps 命令无输出，可能需要检查节点系统版本'
            };
        }

        // 宽松的系统进程过滤（只过滤 top-level 必要进程）
        const hardExclude = new Set([
            'ps', 'grep', 'awk', 'sed', 'tail', 'head', 'sort', 'uniq',
            'bash', 'sh', 'ssh', 'sshd', 'systemd', 'cron', 'rsyslogd',
        ]);

        const matchSet = processNames.length > 0
            ? new Set(processNames.map(p => p.toLowerCase()))
            : null;

        const seen = new Set();

        // 进程名提取：智能判断列位置
        // ps -eo ...args: pid=0 ppid=1 args=2+
        // ps aux / ps -ef: USER=0 PID=1 ... args=10+
        // 策略：从 args 部分提取第一个 token 作为进程名
        const lines = result.output.split('\n');
        const parsed = []; // [{comm, fullArgs, pid}]

        for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line) continue;
            const parts = line.split(/\s+/);
            if (parts.length < 2) continue;

            let pid, fullArgs, comm;

            if (parts[0].match(/^\d+$/)) {
                // 数字开头：ps -eo 格式 (pid, ppid, args)
                pid = parts[0];
                const ppidIdx = parts[1].match(/^\d+$/) ? 1 : -1;
                const argsStartIdx = ppidIdx >= 1 ? 2 : 1;
                fullArgs = parts.slice(argsStartIdx).join(' ');
                // 优先找 -w 后面的路径（supervisor 包装场景），其次用第一个 token
                comm = '';
                for (let i = argsStartIdx; i < parts.length; i++) {
                    if (parts[i] === '-w' && parts[i + 1] && parts[i + 1].startsWith('/')) {
                        comm = parts[i + 1];
                        break;
                    }
                }
                if (!comm) comm = parts[argsStartIdx] || '';
            } else {
                // 非数字开头：ps aux / ps -ef 格式 (USER PID ...)
                fullArgs = parts.slice(1).join(' ');
                // ps aux 格式：USER PID %CPU %MEM VSZ RSS TTY STAT START TIME COMMAND
                // COMMAND 从第 11 列开始（索引 10），可能是多 token
                // 策略：优先找 supervisor -w 后面的绝对路径，其次找 /sf/bin/ 下的可执行文件
                comm = '';
                // 1. 先尝试找 -w 后面的路径（supervisor 包装场景）
                for (let i = 0; i < parts.length; i++) {
                    if (parts[i] === '-w' && parts[i + 1] && parts[i + 1].startsWith('/')) {
                        comm = parts[i + 1];
                        break;
                    }
                }
                // 2. 如果没找到，优先找 /sf/bin/ 下的可执行文件（从后往前）
                if (!comm) {
                    for (let i = parts.length - 1; i >= 10; i--) {
                        const token = parts[i];
                        if (token.startsWith('/sf/bin/')) {
                            comm = token;
                            break;
                        }
                    }
                }
                // 3. 再尝试其他以 / 开头且非 socket/config 的 token（从后往前）
                if (!comm) {
                    for (let i = parts.length - 1; i >= 10; i--) {
                        const token = parts[i];
                        if (token.startsWith('/') && !token.includes('.suplock') && !token.includes('.sock') && !token.endsWith('.yaml') && !token.endsWith('.yml') && !token.endsWith('.conf') && !token.endsWith('.json')) {
                            comm = token;
                            break;
                        }
                    }
                }
                // 4. 最后 fallback 到最后一列
                if (!comm) comm = parts[parts.length - 1] || '';
            }

            // 提取纯进程名（去掉路径）：/sf/bin/redis-server → redis-server
            const baseName = comm.split('/').pop().toLowerCase();

            if (!comm || comm.length < 2) continue;
            if (hardExclude.has(baseName)) continue;
            if (comm.startsWith('[') && comm.endsWith(']')) continue; // 内核线程
            if (!seen.has(baseName)) { seen.add(baseName); } else { continue; }
            seen.add(baseName);

            // 如果指定了进程列表，只返回匹配的（支持带路径和不带路径两种填写方式）
            if (matchSet && !matchSet.has(baseName) && !matchSet.has(comm.toLowerCase())) continue;

            const escaped = fullArgs.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const pattern = escaped.length > 60 ? escaped.substring(0, 60) + '.*' : escaped;

            parsed.push({ comm, fullArgs, pattern, baseName });
        }

        log.info(`[进程] ${host} 解析出 ${parsed.length} 个进程: ${parsed.map(p => p.comm).join(', ')}`);

        return { success: true, processes: parsed.map(p => ({ name: p.baseName || p.comm, path: p.comm, cmdline: p.pattern, full_cmdline: p.fullArgs })), message: '' };
    } catch (err) {
        log.error(`[进程] ${host} SSH 执行异常: ${err.message}`);
        return { success: false, processes: [], message: err.message };
    }
}

module.exports = {
    makeProcessServiceFile,
    ensureLocalExporters,
    installNodeExporter,
    installProcessExporter,
    uninstallExporter,
    listRunningProcesses,
    getLocalPaths
};
