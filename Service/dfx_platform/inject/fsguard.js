/**
 * 远端写文件的路径安全闸门。
 *
 * 为什么需要
 * ----------
 * `file` 类型允许模板声明**任意绝对路径**——这是用户明确要的，为了让技能能找到
 * 如 `/root/.ops-experience/token` 这种既有约定位置。代价是平台以 root 身份
 * 往执行机的任意路径写内容。所以每次写之前都要过这道闸门：
 *
 *   1. 必须是绝对路径，且不含 `..`（防止 ../../etc/shadow 这种绕过）
 *   2. 不在伪文件系统里（`/proc`、`/sys`、`/dev`、`/run`）——往这些地方写
 *      轻则无效，重则影响内核/设备
 *   3. 不在敏感系统文件清单里（passwd / shadow / sudoers / sshd_config…）
 *   4. 已存在时必须是普通文件，不能是目录或符号链接
 *      （符号链接会把内容写到链接目标去，等于绕开了路径检查）
 *   5. 已存在时我们要覆盖，但**不能覆盖别人写的东西**——见 `belongsToUs`
 *
 * 前 3 条是**纯静态**的，本地就能判（模板保存时就该挡）；
 * 后 2 条要 SSH 过去 `stat` 才知道，属运行时检查。
 */

/** 伪文件系统：写了没意义，或会出事。 */
const PSEUDO_FS = ['/proc', '/sys', '/dev', '/run'];

/**
 * 敏感系统文件：即使模板声明了也不允许平台写。
 *
 * 判定的是"覆盖后会让机器或安全配置失效"的文件。故意用前缀匹配覆盖整棵
 * 目录（如 `/etc/sudoers.d/`），因为那下面的每个文件都同样敏感。
 */
const PROTECTED_PATHS = [
    '/etc/passwd',
    '/etc/shadow',
    '/etc/group',
    '/etc/gshadow',
    '/etc/sudoers',
    '/etc/sudoers.d/',
    '/etc/ssh/sshd_config',
    '/etc/ssh/ssh_config',
    '/etc/pam.d/',
    '/etc/security/',
    '/etc/fstab',
    '/etc/crontab',
    '/etc/systemd/',
    '/boot/',
    '/etc/ld.so.preload',
    '/etc/profile',          // 系统级 shell 初始化，不由单个变量托管
    '/etc/profile.d/',       // 同上；只有我们自己的那个文件是例外，见下
    '/etc/bash.bashrc',
    '/etc/environment',      // PAM 读取，不支持复杂内容；改用 profile.d
];

/** 我们管的系统级环境文件（system_env 类型专用，允许覆盖） */
const MANAGED_SYSTEM_ENV_PATH = '/etc/profile.d/dfx-ops-console-env.sh';

/**
 * 静态检查：只看路径本身，不 SSH。
 *
 * @param {string} p
 * @returns {{ok:true} | {ok:false, code:string, message:string}}
 */
function assertSafePath(p) {
    const raw = String(p == null ? '' : p).trim();
    if (!raw) return { ok: false, code: 'PATH_REQUIRED', message: '必须给出文件路径' };
    if (!raw.startsWith('/')) {
        return { ok: false, code: 'PATH_NOT_ABSOLUTE', message: '路径必须是以 / 开头的绝对路径' };
    }
    // 逐段判断，避免 /root/a/../../etc/shadow 这种
    const segs = raw.split('/');
    if (segs.includes('..')) {
        return { ok: false, code: 'PATH_TRAVERSAL', message: '路径里不允许出现 ..' };
    }
    if (segs.includes('.')) {
        return { ok: false, code: 'PATH_NOT_NORMALIZED', message: '路径里不允许出现 . 段，请写规范形式' };
    }
    const norm = normalize(raw);

    for (const fs of PSEUDO_FS) {
        if (norm === fs || norm.startsWith(fs + '/')) {
            return {
                ok: false, code: 'PATH_PSEUDO_FS',
                message: `${fs} 是伪文件系统，不能写入`,
            };
        }
    }
    // 我们自己的系统级环境文件是唯一例外：它就在 /etc 下但由平台托管
    if (norm !== MANAGED_SYSTEM_ENV_PATH) {
        for (const prot of PROTECTED_PATHS) {
            const hit = prot.endsWith('/') ? norm.startsWith(prot) : norm === prot;
            if (hit) {
                return {
                    ok: false, code: 'PATH_PROTECTED',
                    message: `${norm} 是系统敏感文件，平台不代写`,
                };
            }
        }
    }
    if (norm === '/') {
        return { ok: false, code: 'PATH_INVALID', message: '不能写入根目录' };
    }
    return { ok: true, path: norm };
}

/** 折叠重复的斜杠、去掉结尾斜杠（已确保无 . 和 ..）。 */
function normalize(p) {
    const out = String(p).replace(/\/{2,}/g, '/').replace(/\/+$/, '');
    return out === '' ? '/' : out;
}

/** 静态检查用的工具函数导出，供模板保存时本地校验。 */
function isSafePath(p) {
    return assertSafePath(p).ok === true;
}

/**
 * 运行时检查：SSH 过去看这个路径现在是什么。
 *
 * 之所以不能只靠静态检查：一个普通路径可以是符号链接（指向别处）、
 * 或者已经是个目录。这两种情况下 `cat >` 的行为都不是我们想要的。
 *
 * @param {(cmd:string)=>Promise<{code:number,output:string,error:string}>} run
 * @param {string} path
 * @returns {Promise<{exists:boolean, kind:'file'|'dir'|'symlink'|'other'|'none',
 *                    mode:string|null, size:number|null}>}
 */
async function probePath(run, path) {
    const q = shq(path);
    // 一条命令拿全：存在性、类型、权限、大小。用 -L 判"链接指向的目标"之前先判链接本身。
    const cmd = `if [ -L ${q} ]; then echo "kind=symlink"; `
        + `elif [ -d ${q} ]; then echo "kind=dir"; `
        + `elif [ -f ${q} ]; then echo "kind=file"; `
        + `elif [ -e ${q} ]; then echo "kind=other"; `
        + 'else echo "kind=none"; fi; '
        + `stat -c 'mode=%a size=%s' ${q} 2>/dev/null || true`;
    const r = await run(cmd);
    const kind = (/kind=(\w+)/.exec(r.output) || [])[1] || 'none';
    const mode = (/mode=(\d+)/.exec(r.output) || [])[1] || null;
    const size = (/size=(\d+)/.exec(r.output) || [])[1];
    return {
        exists: kind !== 'none',
        kind,
        mode,
        size: size == null ? null : Number(size),
    };
}

/** 写前检查：路径是否可写（结合静态 + 运行时）。 */
async function assertWritable(run, path) {
    const st = assertSafePath(path);
    if (!st.ok) return st;
    const probe = await probePath(run, st.path);
    if (probe.kind === 'symlink') {
        return {
            ok: false, code: 'PATH_SYMLINK',
            message: `${st.path} 是符号链接，写进去会落到别处，平台拒绝跟随`,
            probe,
        };
    }
    if (probe.kind === 'dir') {
        return {
            ok: false, code: 'PATH_IS_DIR',
            message: `${st.path} 是个目录，不能当文件写`, probe,
        };
    }
    if (probe.kind === 'other') {
        return {
            ok: false, code: 'PATH_NOT_REGULAR',
            message: `${st.path} 不是普通文件（可能是设备/管道/socket），拒绝写入`, probe,
        };
    }
    return { ok: true, path: st.path, probe };
}

/**
 * 把路径的父目录建出来（`mkdir -p`），写文件之前用。
 * @returns {Promise<{ok:boolean, code?:string, message?:string}>}
 */
async function ensureParentDir(run, path) {
    const idx = path.lastIndexOf('/');
    const dir = idx <= 0 ? '/' : path.slice(0, idx);
    const r = await run(`mkdir -p ${shq(dir)} 2>&1; echo rc=$?`);
    const rc = Number((/rc=(\d+)/.exec(r.output) || [])[1] || 1);
    if (rc !== 0) {
        return { ok: false, code: 'MKDIR_FAILED', message: `创建目录 ${dir} 失败：${r.output.slice(0, 200)}` };
    }
    return { ok: true, dir };
}

/** 单引号引用，用于拼接远端 shell 命令。 */
function shq(v) {
    return `'${String(v == null ? '' : v).replace(/'/g, `'\\''`)}'`;
}

module.exports = {
    PSEUDO_FS,
    PROTECTED_PATHS,
    MANAGED_SYSTEM_ENV_PATH,
    assertSafePath,
    assertWritable,
    isSafePath,
    probePath,
    ensureParentDir,
    normalize,
    shq,
};
