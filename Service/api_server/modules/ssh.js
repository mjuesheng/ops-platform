/**
 * SSH 远程操作工具
 * 基于 sshpass 实现，支持执行命令和上传文件
 */

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const logger = require('../../utils/logger');
const log = logger.createLogger('ssh');

/**
 * 通过 SSH 执行远程命令
 * @param {string} host - 目标主机 IP
 * @param {string} user - SSH 用户名
 * @param {string} password - SSH 密码
 * @param {string} command - 要执行的命令
 * @param {number} port - SSH 端口，默认 22
 * @param {number} timeout - 超时时间（毫秒），默认 120000
 * @param {{path?: 'default'|'login'|'none'}} [opts] - path 见 remotePathPrefix；
 *   默认 default（自动补 PATH 目录），'none' 表示命令原样下发
 * @returns {Promise<{output: string, error: string|null, code: number}>}
 */
function execCommand(host, user, password, command, port = 22, timeout = 120000, opts) {
    // PATH 统一在这里补，调用方不再各自拼前缀（见 remotePathPrefix 的说明）
    //
    // 剥掉 NUL 字节：spawn 的参数不允许含 \0，否则直接抛
    // ERR_INVALID_ARG_VALUE（实测 `tr "\0" " "` 这类命令会踩到）。
    // 远端 shell 也处理不了命令里的 NUL，去掉不影响语义。
    const safeCommand = String(command == null ? '' : command).replace(/\0/g, '');
    const finalCommand = withRemotePath(safeCommand, opts);
    return new Promise((resolve, reject) => {
        const args = [
            '-p', password,
            'ssh',
            '-o', 'StrictHostKeyChecking=no',
            '-o', 'UserKnownHostsFile=/dev/null',
            '-o', 'ConnectTimeout=30',
            '-p', port.toString(),
            `${user}@${host}`,
            finalCommand
        ];

        const proc = spawn('sshpass', args, { shell: false });

        let output = '';
        let errorOutput = '';

        proc.stdout.on('data', (data) => { output += data.toString(); });
        proc.stderr.on('data', (data) => { errorOutput += data.toString(); });

        proc.on('close', (code) => {
            // 过滤 SSH 已知警告
            const filteredError = errorOutput
                .replace(/Warning: Permanently added .+ to the list of known hosts\./gi, '')
                .trim();
            resolve({ output: output.trim(), error: filteredError || null, code });
        });

        proc.on('error', (err) => {
            if (err.code === 'ENOENT') {
                reject(new Error('sshpass未安装，请执行: apt-get install sshpass'));
            } else {
                reject(err);
            }
        });

        const timeoutTimer = setTimeout(() => {
            proc.kill();
            reject(new Error(`命令执行超时（${timeout}ms）`));
        }, timeout);
        if (timeoutTimer.unref) timeoutTimer.unref();
        proc.on('close', () => clearTimeout(timeoutTimer));
        proc.on('error', () => clearTimeout(timeoutTimer));
    });
}

/**
 * 通过 SCP 上传文件到远程主机
 * @param {string} host - 目标主机 IP
 * @param {string} user - SSH 用户名
 * @param {string} password - SSH 密码
 * @param {string} localPath - 本地文件路径
 * @param {string} remotePath - 远程目标路径
 * @param {number} port - SSH 端口，默认 22
 * @param {number} timeout - 超时时间（毫秒），默认 300000
 * @returns {Promise<{output: string, error: string|null, code: number}>}
 */
function uploadFile(host, user, password, localPath, remotePath, port = 22, timeout = 300000) {
    return new Promise((resolve, reject) => {
        // scp -r 支持目录，-p 支持文件
        const args = [
            '-p', password,
            'scp',
            '-o', 'StrictHostKeyChecking=no',
            '-o', 'UserKnownHostsFile=/dev/null',
            '-o', 'ConnectTimeout=30',
            '-P', port.toString(),
            '-r',   // 递归上传整个目录
            localPath,
            `${user}@${host}:${remotePath}`
        ];

        const proc = spawn('sshpass', args, { shell: false });

        let output = '';
        let errorOutput = '';

        proc.stdout.on('data', (data) => { output += data.toString(); });
        proc.stderr.on('data', (data) => { errorOutput += data.toString(); });

        proc.on('close', (code) => {
            // SSH/scp 的 stderr 通常包含 Warning（非致命），只有 exit code 非 0 才算真正失败
            const filteredError = (code === 0 || code === null)
                ? null
                : errorOutput.trim();
            resolve({ output: output.trim(), error: filteredError, code });
        });

        proc.on('error', (err) => {
            if (err.code === 'ENOENT') {
                reject(new Error('sshpass未安装'));
            } else {
                reject(err);
            }
        });

        const timeoutTimer = setTimeout(() => {
            proc.kill();
            reject(new Error(`上传超时（${timeout}ms）`));
        }, timeout);
        if (timeoutTimer.unref) timeoutTimer.unref();
        proc.on('close', () => clearTimeout(timeoutTimer));
        proc.on('error', () => clearTimeout(timeoutTimer));
    });
}

/**
 * 通过 SCP 上传「字符串内容」到远程文件。
 * 相比 `echo '<base64>' | base64 -d > file` 内联写法，可避免内容过大时命令行参数超长（spawn E2BIG）。
 * @param {string} host - 目标主机 IP
 * @param {string} user - SSH 用户名
 * @param {string} password - SSH 密码
 * @param {string} remotePath - 远程目标文件路径（父目录需已存在）
 * @param {string} content - 要写入的文件内容
 * @param {number} port - SSH 端口，默认 22
 * @param {number} timeout - 超时时间（毫秒）
 * @returns {Promise<{output: string, error: string|null, code: number}>}
 */
async function writeRemoteFile(host, user, password, remotePath, content, port = 22, timeout = 30000) {
    const tmpFile = path.join(os.tmpdir(), `sf_remote_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.tmp`);
    try {
        await fs.promises.writeFile(tmpFile, content, 'utf8');
        return await uploadFile(host, user, password, tmpFile, remotePath, port, timeout);
    } finally {
        await fs.promises.unlink(tmpFile).catch(() => {});
    }
}

/**
 * 测试 SSH 连接是否正常
 * @param {string} host - 目标主机 IP
 * @param {string} user - SSH 用户名
 * @param {string} password - SSH 密码
 * @param {number} port - SSH 端口，默认 22
 * @returns {Promise<{ok: boolean, message: string}>}
 */
async function testConnection(host, user, password, port = 22) {
    try {
        const result = await execCommand(host, user, password, 'echo ok', port, 20000);
        if (result.code === 0 && result.output === 'ok') {
            return { ok: true, message: 'SSH 连接正常' };
        }
        return { ok: false, message: result.error || `连接失败 (退出码: ${result.code})` };
    } catch (err) {
        return { ok: false, message: err.message };
    }
}

/**
 * 是否为需要经由「容器 → 宿主机」转发的产品类型。
 * SCP 的 22345 端口进入的是 scp-container 容器，容器内提供 ssh_host 命令可再 SSH 到宿主机。
 */
function isScpProduct(product) {
    const p = String(product || '').toLowerCase();
    return p === 'scp' || p.startsWith('scp_') || p === 'ske' || p === 'ske_business';
}

/**
 * POSIX shell 单引号转义：把任意字符串安全包成单个 shell 参数。
 * 例: a'b → 'a'\''b'
 */
function shellQuote(value) {
    const s = String(value == null ? '' : value);
    return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** 把配置里的目录项转成 shell 里可用的写法（~ 用 $HOME 展开，路径加引号） */
function pathEntry(dir) {
    const s = String(dir);
    if (s === '~' || s.startsWith('~/')) {
        return `"$HOME"/"${s.replace(/^~\/*/, '')}"`.replace(/\/"$/, '"');
    }
    return `"${s}"`;
}

/**
 * 远端命令的 PATH 前缀。
 *
 * 为什么放在这里而不是各个调用方：远端用户级工具（csc / codex / cs-cloud / npm）
 * 装在 ~/.costrict/bin、/config/.local/nodejs/bin 这类非标准目录里，而
 * `ssh host <cmd>` 拿到的是 sshd 的默认 PATH。以前每个模块各自拼前缀
 * （skill_sync 读配置、csc_executor_setup 自己写死、knowledge_inject 写绝对路径、
 * batch_ops 干脆不补），同一台机器在不同功能里会给出不同结论——
 * 典型症状是"体检说没装 csc，安装却能装上"。
 *
 * 统一在这里补的好处：execCommand 是唯一知道"我要在这台机器上跑一条命令"的地方，
 * 新增功能不必再关心 PATH，也不会再分叉。
 *
 * @param {'default'|'login'} mode - default: 静态目录 + rc 脚本；
 *   login: 额外用交互式 shell 语义（部分机器只在 .bashrc 里设 PATH）
 * @returns {string} 可直接前置到命令的 shell 片段
 */
function remotePathPrefix(mode) {
    let cfg;
    try {
        cfg = require('../../../config').loadShenmaConfig() || {};
    } catch (_) {
        return '';
    }
    const dirs = (cfg.remote_path_prepend || []).filter(d => d && String(d).trim());
    const rcs = (cfg.remote_shell_rc || []).filter(f => f && String(f).trim());

    const parts = [];
    if (mode === 'login') {
        // 交互式 shell 才会读 .bashrc 尾部的 nvm/asdf 初始化
        parts.push('source "$HOME/.bashrc" >/dev/null 2>&1;');
    }
    for (const f of rcs) {
        parts.push(`source "$HOME"/"${String(f).replace(/^~\/*/, '')}" >/dev/null 2>&1;`);
    }
    if (dirs.length) {
        // 配置目录在前、原 PATH 在后：这些目录里装的是用户特意装的工具
        // （~/.costrict/bin 下的 csc/codex 可能是新版），必须优先于 /usr/bin 的旧版。
        parts.push(`export PATH=${dirs.map(pathEntry).join(':')}:"$PATH";`);
    }
    return parts.join(' ');
}

/**
 * 远端命令是否需要默认补 PATH。
 *
 * 不能无条件补的场景：
 *   - 经 ssh_host 转发的宿主机命令（前缀会在容器里生效，语义不对）；
 *   - installer 里包在容器内的原生命令；
 *   - 纯粹的连通性探测（echo ok）。
 * 这些调用显式传 { path: 'none' }。
 */
const PATH_MODE_NONE = 'none';

function withRemotePath(command, opts) {
    const mode = (opts && opts.path) || 'default';
    if (mode === PATH_MODE_NONE) return command;
    const prefix = remotePathPrefix(mode === 'login' ? 'login' : 'default');
    if (!prefix) return command;
    return `${prefix} ${command}`;
}

/**
 * 在目标机器上执行命令，SCP 自动经 ssh_host 转发到宿主机执行。
 *
 * 注意：ssh_host 内部是 `ssh ... root@127.0.0.1 "$@"`，
 * 整条命令必须作为单个参数传入，否则管道/重定向会在容器侧执行。
 *
 * @param {string} host - 目标 IP
 * @param {string} user - SSH 用户
 * @param {string} password - SSH 密码
 * @param {string} command - 要执行的命令
 * @param {number} port - SSH 端口
 * @param {number} timeout - 超时毫秒
 * @param {string} product - 产品类型（scp 时转发到宿主机）
 * @param {string} hostCommand - 宿主机转发命令名，默认 ssh_host
 */
function execCommandOnHost(host, user, password, command, port = 22, timeout = 120000, product = 'hci', hostCommand = 'ssh_host') {
    if (isScpProduct(product)) {
        const wrapped = `${hostCommand || 'ssh_host'} ${shellQuote(command)}`;
        // ssh_host 会把命令转发到宿主机执行，PATH 前缀只会落在容器侧，语义不对
        return execCommand(host, user, password, wrapped, port, timeout, { path: PATH_MODE_NONE });
    }
    return execCommand(host, user, password, command, port, timeout);
}

module.exports = {
    execCommand,
    execCommandOnHost,
    uploadFile,
    writeRemoteFile,
    testConnection,
    isScpProduct,
    shellQuote,
    // 导出供调用方判断/复用，也供单测断言前缀内容
    remotePathPrefix,
    withRemotePath,
};
