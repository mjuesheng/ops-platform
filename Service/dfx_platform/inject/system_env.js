/**
 * system_env —— 写系统级环境变量文件（`/etc/profile.d/*.sh`）
 *
 * 这是四种类型里**风险最高**的一种，原因在于生效机制：
 *
 *   codex 继承的是 **daemon 的环境**，而 daemon 从来不走登录 shell，
 *   也不会重读 `/etc/profile.d`。所以：
 *
 *     写文件 → 重启 codex 子进程  ❌ 不够，新 codex 继承的还是 daemon 的旧环境
 *     写文件 → 重启 daemon         ✅ 才行，但 daemon 重启会中断该机器上
 *                                    所有会话（连带 codex）
 *
 * 因此「已注入」的判定**不能看文件写了没有**，必须看进程真拿到了没有：
 *
 *   WRITTEN      文件里有托管块                        ← 最弱，不代表生效
 *   LOGIN_OK     新 ssh 登录会话里 `bash -lc 'echo $VAR'` 有值  ← 只证明新 shell 能读
 *   LIVE         `/proc/<codex_pid>/environ` 里真有该变量        ← 唯一算数
 *
 * 只到 WRITTEN/LOGIN_OK 时状态是 `WRITTEN_NOT_LIVE`，页面文案要写清
 * 「已写入，但当前进程未生效，需要重启 daemon」。绝不能说「已注入」——
 * 之前 codex 挂掉那次就是因为「文件有内容」被当成了「进程真拿到」。
 *
 * 为什么不用 `/etc/environment`：它由 PAM 读取，只对 login 会话生效，
 * 且格式不支持引号/命令替换等复杂内容。`profile.d/*.sh` 是普通 shell 脚本，
 * 表达力足够，且天然隔离在单独文件里（不碰用户已有的 profile）。
 */
const fsguard = require('./fsguard');

const TARGET = fsguard.MANAGED_SYSTEM_ENV_PATH;

const BLOCK_BEGIN = '# >>> dfx-ops-console system env (managed, do not edit) >>>';
const BLOCK_END = '# <<< dfx-ops-console system env (managed) <<<';

/** 历史标记，只增不删（同 codex_env 的教训）。 */
const LEGACY_MARKERS = [];

/** 找托管块，返回 [{begin,end,body,legacy}]。 */
function findManagedBlocks(text) {
    const t = String(text || '');
    const markers = [{ begin: BLOCK_BEGIN, end: BLOCK_END, legacy: false }].concat(LEGACY_MARKERS);
    const found = [];
    for (const m of markers) {
        let from = 0;
        for (;;) {
            const s = t.indexOf(m.begin, from);
            if (s < 0) break;
            const e = t.indexOf(m.end, s);
            if (e < 0) break;
            found.push({ begin: s, end: e + m.end.length, body: t.slice(s, e + m.end.length), legacy: m.legacy });
            from = e + m.end.length;
        }
    }
    return found.sort((a, b) => a.begin - b.begin);
}

function removeManagedBlocks(text) {
    const blocks = findManagedBlocks(text);
    if (!blocks.length) return String(text || '');
    let out = '';
    let cursor = 0;
    for (const b of blocks) { out += String(text).slice(cursor, b.begin); cursor = b.end; }
    out += String(text).slice(cursor);
    return out;
}

/** shell 赋值语句里的值。用双引号 + 转义，支持空格和常见符号。 */
function shellValue(v) {
    return '"' + String(v).replace(/[\\"$`]/g, ch => '\\' + ch) + '"';
}

/**
 * 生成/替换托管块。文件只由平台拥有，没有块就追加、有块就整块换。
 *
 * 与 codex_env 不同：这里不存在「外来同名表」的概念（没人会手写
 * `/etc/profile.d/dfx-ops-console-env.sh`），所以用文件名本身做归属。
 */
function upsertManagedBlock(existing, pairs) {
    const text = String(existing || '');
    const list = (pairs || []).filter(p => p && p.env_var);
    const lines = [BLOCK_BEGIN];
    list.forEach(p => lines.push(`export ${p.env_var}=${shellValue(p.secret)}`));
    lines.push(BLOCK_END, '');
    const block = lines.join('\n');

    const blocks = findManagedBlocks(text);
    if (blocks.length) {
        const before = text.slice(0, blocks[0].begin);
        const after = removeManagedBlocks(text.slice(blocks[0].begin));
        const head = before.replace(/\n+$/, '');
        return head + (head.trim() ? '\n\n' : '') + block + after.replace(/^\n+/, '');
    }
    const sep = !text ? '' : (text.endsWith('\n') ? '\n' : '\n\n');
    return text + sep + block;
}

function stripManagedBlock(text) {
    const t = String(text || '');
    if (!findManagedBlocks(t).length) return t;
    return removeManagedBlocks(t);
}

/** 从托管块里读变量名。 */
function readManagedVars(text) {
    const blocks = findManagedBlocks(String(text || ''));
    const names = [];
    for (const b of blocks) {
        for (const m of b.body.matchAll(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)) names.push(m[1]);
    }
    return [...new Set(names)];
}

function create(ctx) {
    const { run, writeRemote, readFile } = ctx;

    /**
     * 只跑 `cat` 读文件（不存在就空）。
     *
     * 不用 ctx.readFile：后者直接对文件做 SFTP 读，文件不存在会抛异常，
     * 而这里的惯例是"不存在 = 空内容"。
     */
    async function readTarget() {
        const r = await run(`cat ${fsguard.shq(TARGET)} 2>/dev/null || true`);
        if (r.code !== 0 && !/No such file/i.test(r.error || r.output || '')) {
            throw new Error(`读 ${TARGET} 失败：${r.error || r.code}`);
        }
        return r.output || '';
    }

    /** 找出 codex 进程 pid（daemon 的子进程）。没有就返回 null。 */
    async function codexPid() {
        const r = await run('pgrep -f "codex app-server" 2>/dev/null | head -1');
        const pid = r.output.trim();
        return /^\d+$/.test(pid) ? pid : null;
    }

    /** 读一个进程的 environ，看有没有这个变量。 */
    async function procHas(pid, name) {
        if (!pid) return false;
        const r = await run(`tr '\\0' '\\n' < /proc/${fsguard.shq(pid)}/environ 2>/dev/null `
            + `| grep -c '^${name}=' || true`);
        return Number(r.output.trim() || 0) > 0;
    }

    return {
        type: 'system_env',

        describe() {
            return {
                type: 'system_env',
                label: '系统环境变量',
                target: '/etc/profile.d/dfx-ops-console-env.sh',
                effective_scope: 'login-shell-and-daemon-restart',
                notes: '写入 /etc/profile.d/dfx-ops-console-env.sh，对新的登录 shell 生效。'
                    + '**但 codex 继承的是 daemon 的环境，daemon 不会重读 profile.d，'
                    + '所以必须重启 daemon 才能让 codex 真正拿到，而 daemon 重启会中断'
                    + '该机器上所有会话。**平台不会自动做这一步。',
                needs_restart: true,
                // 区别于 codex_env：这个连 restart-agent 都不够，要重启 daemon
                restart_scope: 'daemon',
                dangerous: true,
            };
        },

        async inject(items) {
            const entries = [];
            if (!items.length) return { changed: false, entries, paths: [TARGET], needs_restart: false };

            const guard = await fsguard.assertWritable(run, TARGET);
            if (!guard.ok) {
                items.forEach(it => entries.push({
                    env_var: it.env_var, ok: false, code: guard.code, message: guard.message,
                }));
                return { changed: false, entries, paths: [TARGET], needs_restart: false };
            }

            try {
                const existing = await readTarget();
                const want = items.map(it => ({ env_var: it.env_var, secret: it.secret }));
                const next = upsertManagedBlock(existing, want);
                let changed = false;
                if (next !== existing) {
                    if (existing) await run(`cp -p ${fsguard.shq(TARGET)} ${fsguard.shq(TARGET + '.opsbak')} 2>/dev/null || true`);
                    await writeRemote(TARGET, next);
                    await run(`chmod 600 ${fsguard.shq(TARGET)} 2>/dev/null || true`);
                    changed = true;
                }

                // 回读：文件名要在块里
                const back = await readTarget();
                const written = readManagedVars(back);
                for (const it of items) {
                    if (!written.includes(it.env_var)) {
                        entries.push({
                            env_var: it.env_var, ok: false, code: 'VERIFY_FAILED',
                            message: `已写 ${TARGET}，但回读没找到 ${it.env_var}`,
                        });
                        continue;
                    }
                    // 写成功 ≠ 生效。这里只证明文件写对了，页面会按 WRITTEN_NOT_LIVE 显示
                    entries.push({
                        env_var: it.env_var, ok: false, code: 'WRITTEN_NOT_LIVE',
                        message: `已写入 ${TARGET}，但当前 codex 进程还拿不到；`
                            + '需要重启 daemon（会中断会话）才生效',
                    });
                }
                // 有改动就要重启（daemon 级），由调用方决定做不做
                return { changed, entries, paths: [TARGET], needs_restart: changed, restart_scope: 'daemon' };
            } catch (e) {
                items.forEach(it => entries.push({
                    env_var: it.env_var, ok: false, code: 'WRITE_FAILED',
                    message: `写 ${TARGET} 失败：${e.message}`,
                }));
                return { changed: false, entries, paths: [TARGET], needs_restart: false };
            }
        },

        async status(items) {
            const out = { entries: [], present: [], code: null, message: null };
            const text = await readTarget();
            const written = readManagedVars(text);
            const pid = await codexPid();

            for (const it of items) {
                const inFile = written.includes(it.env_var);
                if (!inFile) {
                    out.entries.push({
                        env_var: it.env_var, state: 'absent', ok: false, code: 'NOT_WRITTEN',
                        message: `${TARGET} 里没有 ${it.env_var}`,
                    });
                    continue;
                }
                // 文件里有 → 再看进程。顺序：LIVE > WRITTEN（LOGIN_OK 只是中间态，
                // 不进 entries 的 state，避免页面出现第三种说法）
                const live = await procHas(pid, it.env_var);
                if (live) {
                    out.present.push(it.env_var);
                    out.entries.push({
                        env_var: it.env_var, state: 'live', ok: true, code: null,
                        message: `已写入 ${TARGET}，且当前 codex 进程（pid ${pid}）已拿到`,
                    });
                } else {
                    out.entries.push({
                        env_var: it.env_var, state: 'written_not_live', ok: false,
                        code: 'WRITTEN_NOT_LIVE',
                        message: `已写入 ${TARGET}，但当前 codex 进程${pid ? `（pid ${pid}）` : ''}没拿到；`
                            + '需要重启 daemon（会中断会话）才生效',
                    });
                }
            }
            const n = out.present.length;
            out.message = n === items.length && items.length
                ? `已生效（${n}/${items.length}，进程环境可见）`
                : `${n}/${items.length} 已生效` + (n === 0 ? '；文件可能已写入但进程未拿到' : '');
            return out;
        },

        async revoke() {
            try {
                const text = await readTarget();
                const next = stripManagedBlock(text);
                if (next === text) return { ok: true, changed: false, message: '托管块本来就不存在' };
                if (!next.trim()) {
                    await run(`rm -f ${fsguard.shq(TARGET)} 2>&1; echo rc=$?`);
                } else {
                    await writeRemote(TARGET, next);
                    await run(`chmod 600 ${fsguard.shq(TARGET)} 2>/dev/null || true`);
                }
                return { ok: true, changed: true, message: '已移除系统变量托管块（重启 daemon 后彻底失效）' };
            } catch (e) {
                return { ok: false, message: `移除失败：${e.message}` };
            }
        },
    };
}

module.exports = {
    create,
    TARGET,
    findManagedBlocks,
    removeManagedBlocks,
    upsertManagedBlock,
    stripManagedBlock,
    readManagedVars,
    shellValue,
    BLOCK_BEGIN,
    BLOCK_END,
};
