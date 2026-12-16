/**
 * 调度类写接口的来源取证。
 *
 * 为什么需要：`POST /api/testclaw/tasks` 被反复用不存在的环境（198.51.100.129）
 * 建出巡检记录。访问日志只能看到 `[127.0.0.1]` —— 因为调用来自本机回环，
 * 且该请求不带登录态。回环地址不带工号、日志也没有任何调用方特征，
 * 于是"谁在调"完全无法回答，只能人工翻日志猜。
 *
 * 这里在请求进来时一次性取证，供业务日志和库记录两处使用：
 *   - 连接层：socket 的对端地址/端口（回环调用能看到对端端口，可进一步查进程）
 *   - 转发层：X-Forwarded-For / X-Real-IP（只有本机/内网反代才会带）
 *   - 调用方特征：UA、Referer、Content-Type、是否带 Cookie（判断有没有登录态）
 *   - 进程特征（仅回环）：socket inode → /proc/net/tcp*，反查占用该端口的 PID/命令行。
 *     这是区分"平台自己内部调用"和"有人在本机 curl/脚本调用"的唯一硬证据。
 */

const fs = require('fs');

/** 命中这些词说明调用方是命令行/脚本，不是浏览器 */
const CLI_UA_RE = /^(curl|wget|python-requests|python-urllib|httpie|node-fetch|undici|axios|go-http-client|java\/|okhttp|libwww|powershell)/i;

/**
 * 从 socket 反查对端进程（仅回环有意义）。
 * /proc/net/tcp 里本地/远端地址是 8 位小端十六进制，inode 与 socket fd 的 inode 一致。
 * 读不到（权限/非 Linux/已关闭）一律返回 null，取证失败不该影响业务。
 *
 * @param {import('net').Socket} socket
 * @returns {{pid:number,comm:string,cmdline:string}|null}
 */
function lookupPeerProcess(socket) {
    try {
        const remotePort = socket && socket.remotePort;
        const remoteAddr = socket && socket.remoteAddress;
        if (!remotePort || !remoteAddr) return null;

        const ip = remoteAddr.replace('::ffff:', '');
        if (!/^(127\.|::1$)/.test(ip) && !/^::ffff:127\./.test(remoteAddr)) return null;

        const hexPort = remotePort.toString(16).toUpperCase().padStart(4, '0');
        // 127.0.0.1 → 0100007F；::1 走 tcp6，格式为 ...0001
        const hexIp = ip === '::1' ? null : ip.split('.').reverse().map(n => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();

        const inode = findInode(hexPort, hexIp);
        if (!inode) return null;

        for (const pid of fs.readdirSync('/proc').filter(d => /^\d+$/.test(d))) {
            let fds;
            try { fds = fs.readdirSync(`/proc/${pid}/fd`); } catch (_) { continue; }
            for (const fd of fds) {
                let link;
                try { link = fs.readlinkSync(`/proc/${pid}/fd/${fd}`); } catch (_) { continue; }
                if (link === `socket:[${inode}]`) {
                    return {
                        pid: Number(pid),
                        comm: readTrim(`/proc/${pid}/comm`),
                        cmdline: readTrim(`/proc/${pid}/cmdline`).replace(/\0/g, ' ').trim(),
                    };
                }
            }
        }
        return null;
    } catch (_) {
        return null;
    }
}

function findInode(hexPort, hexIp) {
    for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
        let text;
        try { text = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
        for (const line of text.split('\n').slice(1)) {
            const cols = line.trim().split(/\s+/);
            if (cols.length < 10) continue;
            const local = cols[1];
            const port = local.split(':')[1];
            if (port !== hexPort) continue;
            if (hexIp && !local.split(':')[0].endsWith(hexIp)) continue;
            if (cols[3] !== '01') continue; // 01 = ESTABLISHED
            return cols[9];
        }
    }
    return null;
}

function readTrim(file) {
    try { return fs.readFileSync(file, 'utf8').trim(); } catch (_) { return ''; }
}

/**
 * 命令行里的凭据就地打码。
 *
 * 为什么必要：`curl -d '{"cloud_password":"<REDACTED>"}'` 这类调用，凭据在 argv 里，
 * 原样落盘就等于把密码写进日志。凭据值的边界是"后面跟下一个 -flag / 引号 / 结尾"，
 * 而 JSON 的 `"key":"value"` 和 `key=value` 两种写法都要覆盖。
 */
const CMD_SECRET_RE = /((?:cloud_)?pass(?:word|wd)?|pwd|token|secret|credential|api[-_]?key|access[-_]?key)(\\?["']?\s*[:=]\s*)(\\?["']?)([^\s"',}]{2,})/gi;

function maskCmdline(cmd) {
    return cmd.replace(CMD_SECRET_RE, (m, key, sep, quote) => `${key}${sep}${quote}***`);
}

/**
 * 采集调用方特征，返回一行可直接拼进日志的 `<key>=<value>` 串。
 * 任何字段取不到就省略，不写 `undefined`。
 *
 * @param {import('express').Request} req
 * @returns {string}
 */
function describeCaller(req) {
    const parts = [];
    const socket = req.socket || {};
    const ip = socket.remoteAddress?.replace('::ffff:', '') || '-';
    parts.push(`peer=${ip}:${socket.remotePort || '-'}`);

    const xff = req.headers['x-forwarded-for'];
    if (xff) parts.push(`xff=${String(xff).split(',')[0].trim()}`);
    const xrip = req.headers['x-real-ip'];
    if (xrip) parts.push(`xrealip=${xrip}`);

    const ua = req.headers['user-agent'];
    if (ua) {
        parts.push(`ua="${String(ua).slice(0, 120)}"`);
        if (CLI_UA_RE.test(String(ua))) parts.push('kind=cli');
        else if (/mozilla/i.test(String(ua))) parts.push('kind=browser');
    } else {
        // 现代浏览器必发 UA；没有 UA 基本就是脚本
        parts.push('ua="-"', 'kind=no-ua');
    }

    const ref = req.headers.referer || req.headers.referrer;
    if (ref) parts.push(`referer="${String(ref).slice(0, 120)}"`);

    const origin = req.headers.origin;
    if (origin) parts.push(`origin=${origin}`);

    // 有没有登录态：决定请求是"人点的页面"还是"裸接口调用"
    const hasCookie = Boolean(req.headers.cookie);
    parts.push(`cookie=${hasCookie ? 'yes' : 'no'}`);
    parts.push(`auth=${req.headers.authorization ? 'yes' : 'no'}`);

    const proc = lookupPeerProcess(socket);
    if (proc) {
        parts.push(`proc_pid=${proc.pid}`, `proc_comm=${proc.comm}`,
            `proc_cmd="${maskCmdline(proc.cmdline).slice(0, 160)}"`);
    }

    return parts.join(' ');
}

module.exports = { describeCaller, lookupPeerProcess, maskCmdline, CLI_UA_RE };
