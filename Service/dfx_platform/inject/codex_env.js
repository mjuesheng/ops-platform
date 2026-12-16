/**
 * codex_env —— 把变量写进 codex 的 `[shell_environment_policy.set]`
 *
 * 为什么是这条路
 * --------------
 * 技能脚本是 codex 启动的子进程，只能拿到 codex 给它的环境。执行机上的 codex
 * 由 cs-cloud daemon 拉起，实测这些路都不通：
 *
 *   - 改 `.profile` / `.bashrc`：daemon 不走登录 shell，`.bashrc` 首行
 *     `[ -z "$PS1" ] && return`，非交互直接返回；
 *   - `BASH_ENV`：只对 bash 自己的 `-c` 生效，daemon 早已运行；
 *   - SSH 会话里 export：传不到 daemon 的进程环境（`/proc/<pid>/environ` 证实）；
 *   - daemon 自身的 `CS_CLOUD_*`：是它自己用的，不会下传给 codex。
 *
 * `shell_environment_policy.set.<VAR>` 是 codex 构造工具子进程环境的官方入口，
 * 实测有效。所以写配置 + 重启 codex 子进程（`cs-cloud restart-agent`）即可生效，
 * 不需要动 daemon。
 *
 * 注意：该变量**不会**出现在 codex 自己的 `/proc/<pid>/environ` 里——
 * `shell_environment_policy` 只作用于它拉起的工具子进程。想验证就让它跑一条
 * `echo ${#VAR}`，而不是去读 codex 的 environ。
 */
const { writeRemoteFile } = require('../../api_server/modules/ssh');
const fsguard = require('./fsguard');

/** 托管块边界。整段（含首尾标记）由平台负责，块外内容原样保留。 */
const BLOCK_BEGIN = '# >>> dfx-ops-console env injection (managed, do not edit) >>>';
const BLOCK_END = '# <<< dfx-ops-console env injection (managed) <<<';

/**
 * 历史上用过的托管块标记，**必须一直认得**。
 *
 * 教训：标记曾是 `knowledge token`，改成 `env injection` 后，新代码在旧文件里
 * 找不到自己起的名字，就当成"从没注入过"，直接追加一整块 —— 于是同一个
 * `[shell_environment_policy.set]` 出现两遍，TOML 禁止重复定义，codex 起不来。
 *
 * 所以标记只增不删：新增标记要加到这里，旧的要留着认。
 */
const LEGACY_MARKERS = [
    {
        begin: '# >>> dfx-ops-console knowledge token (managed, do not edit) >>>',
        end: '# <<< dfx-ops-console knowledge token (managed) <<<',
    },
];

/** 我们写进配置的表头。用于判断"文件里已经有这张表了"。 */
const MANAGED_TABLE = '[shell_environment_policy.set]';

/** TOML 基本字符串转义。token 通常是 [A-Za-z0-9_-]，仍按规范转义。 */
function tomlString(v) {
    return '"' + String(v).replace(/[\\"\x00-\x1f\x7f]/g, (ch) => {
        if (ch === '\\') return '\\\\';
        if (ch === '"') return '\\"';
        const code = ch.charCodeAt(0);
        return code === 9 ? '\\t' : code === 10 ? '\\n' : code === 13 ? '\\r'
            : `\\u${code.toString(16).padStart(4, '0')}`;
    }) + '"';
}

/**
 * 找出文件里所有由平台托管的块（当前标记 + 所有历史标记）。
 *
 * 返回 `[{begin, end, body, legacy}]`，按出现顺序、互不重叠。`begin`/`end`
 * 是标记所在的下标区间。多个块**都要找到**——旧版本可能残留一到多块，
 * 只替换第一块会把其余的留在文件里，重复表头照样炸。
 */
function findManagedBlocks(text) {
    const t = String(text || '');
    const markers = [{ begin: BLOCK_BEGIN, end: BLOCK_END, legacy: false }]
        .concat(LEGACY_MARKERS.map(m => ({ begin: m.begin, end: m.end, legacy: true })));
    const found = [];
    for (const m of markers) {
        let from = 0;
        for (;;) {
            const s = t.indexOf(m.begin, from);
            if (s < 0) break;
            const e = t.indexOf(m.end, s);
            if (e < 0) break;   // 只有开头没结尾：坏块，不当成自己的
            found.push({ begin: s, end: e + m.end.length, body: t.slice(s, e + m.end.length), legacy: m.legacy });
            from = e + m.end.length;
        }
    }
    return found.sort((a, b) => a.begin - b.begin);
}

/** 把托管块从文本里全部摘掉（保留块外内容）。 */
function removeManagedBlocks(text) {
    const blocks = findManagedBlocks(text);
    if (!blocks.length) return String(text || '');
    let out = '';
    let cursor = 0;
    for (const b of blocks) {
        out += String(text).slice(cursor, b.begin);
        cursor = b.end;
    }
    out += String(text).slice(cursor);
    return out.replace(/\n{3,}/g, '\n\n');
}

/**
 * 文件里**块外**是否已经存在 `[shell_environment_policy.set]`。
 *
 * 有就说明这张表已经有人在管（用户手写、或别的工具写的）。此时再追加
 * 我们那块就是重复定义表头，TOML 直接解析失败——**宁可拒绝也不能硬写**。
 */
function hasForeignTable(text) {
    const rest = removeManagedBlocks(text);
    return /^\s*\[shell_environment_policy\.set\]\s*$/m.test(rest);
}

/**
 * 生成/替换托管块。`pairs` 是 `[{env_var, secret}]`。
 *
 * 用 `[shell_environment_policy.set]` 表头而不是 dotted key：整块由平台拥有，
 * 替换时整段换掉（含历史标记留下的旧块），永远不会和用户自己写的 `set` 冲突。
 *
 * 三种情形：
 *   - 找到自己的块（含历史标记）→ 全部摘掉，在**第一块原位置**写新块；
 *   - 没有自己的块，但块外已有人写了同一张表 → **抛错**，不制造重复表头；
 *   - 都没有 → 追加到末尾。
 */
function upsertManagedBlock(existing, pairs) {
    const text = String(existing || '');
    const list = (pairs || []).filter(p => p && p.env_var);
    const lines = [BLOCK_BEGIN, MANAGED_TABLE];
    list.forEach(p => lines.push(`${p.env_var} = ${tomlString(p.secret)}`));
    lines.push(BLOCK_END, '');
    const block = lines.join('\n');

    const blocks = findManagedBlocks(text);
    if (blocks.length) {
        // 全部摘掉后在**第一块原来的位置**插回新块：旧标记块不会残留成第二份表
        const before = text.slice(0, blocks[0].begin);
        const after = removeManagedBlocks(text.slice(blocks[0].begin));
        const head = before.replace(/\n+$/, '');
        return head + (head.trim() ? '\n\n' : '') + block + after.replace(/^\n+/, '');
    }
    if (hasForeignTable(text)) {
        const e = new Error('执行机配置里已存在 [shell_environment_policy.set]（不是平台写入的），'
            + '再写会重复定义该表导致 codex 无法启动；请先手工处理该段');
        e.code = 'FOREIGN_TABLE';
        throw e;
    }
    const sep = !text ? '' : (text.endsWith('\n') ? '\n' : '\n\n');
    return text + sep + block;
}

/** 从配置里移除托管块（含历史标记留下的）；没有就原样返回。 */
function stripManagedBlock(text) {
    const t = String(text || '');
    if (!findManagedBlocks(t).length) return t;
    return removeManagedBlocks(t);
}

/** 读托管块里出现过哪些变量名（回读校验用；不取值）。 */
function readManagedVars(text) {
    const t = String(text || '');
    const blocks = findManagedBlocks(t);
    if (!blocks.length) return [];
    const names = [];
    for (const b of blocks) {
        for (const m of b.body.matchAll(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)) names.push(m[1]);
    }
    return [...new Set(names)];
}

function create(ctx) {
    const { run, writeRemote, conf } = ctx;

    /** 配置路径由 ctx 给（codex_home 可配）。 */
    const path = () => ctx.codexConfigPath();

    async function readToml() {
        const r = await run(`cat ${fsguard.shq(path())} 2>/dev/null || true`);
        if (r.code !== 0) throw new Error(`读 ${path()} 失败：${r.error || r.code}`);
        return r.output;
    }

    return {
        type: 'codex_env',

        describe() {
            return {
                type: 'codex_env',
                label: 'codex 环境变量',
                // 落点：每种类型的固有属性，前端直接展示，不要自己拼字符串
                target: '~/.codex/config.toml 的 [shell_environment_policy.set]',
                effective_scope: 'codex-tool-subprocess',
                notes: '写进 codex 配置的 [shell_environment_policy.set]，'
                    + '由 codex 在拉起技能子进程时施加。生效需要重启 codex 子进程'
                    + '（cs-cloud restart-agent），不影响 daemon 和其它机器。',
                needs_restart: true,
            };
        },

        /**
         * @param {Array<{env_var,secret,host,label}>} items
         * @returns {Promise<{changed:boolean, entries:Array, paths:string[], needs_restart:boolean}>}
         */
        async inject(items) {
            const p = path();
            const entries = [];
            let changed = false;

            // 一条都没有就不动文件（否则会把托管块清空，等于撤销）
            if (!items.length) {
                return { changed: false, entries, paths: [], needs_restart: false };
            }

            try {
                const existing = await readToml();
                // 全部重算：托管块里的内容由本轮 items 决定
                const want = items.map(it => ({ env_var: it.env_var, secret: it.secret }));
                const next = upsertManagedBlock(existing, want);
                if (next !== existing) {
                    // 写前备份：codex 因配置非法起不来的事故已经发生过一次
                    await run(`cp -p ${fsguard.shq(p)} ${fsguard.shq(p + '.opsbak')} 2>/dev/null || true`);
                    // scp 覆盖写：长 token 不拼命令行、不进 shell 历史
                    await writeRemote(p, next);
                    await run(`chmod 600 ${fsguard.shq(p)} 2>/dev/null || true`);
                    changed = true;
                }

                // 回读校验：**每个变量名都要在托管块里**
                const back = await readToml();
                const written = readManagedVars(back);
                const blocks = findManagedBlocks(back);
                if (blocks.length > 1) {
                    // 写完之后反而多块 → 我们自己的逻辑出问题了，如实报
                    items.forEach(it => entries.push({
                        env_var: it.env_var, ok: false, code: 'DUPLICATE_BLOCK',
                        message: `写入后配置里出现 ${blocks.length} 个托管块，codex 会启动失败`,
                    }));
                    return { changed, entries, paths: [p], needs_restart: false };
                }
                for (const it of items) {
                    if (written.includes(it.env_var)) {
                        entries.push({ env_var: it.env_var, ok: true, code: null, message: null });
                    } else {
                        entries.push({
                            env_var: it.env_var, ok: false, code: 'VERIFY_FAILED',
                            message: `已写 ${p}，但回读没找到 ${it.env_var}`,
                        });
                    }
                }
            } catch (e) {
                const code = (e && e.code === 'FOREIGN_TABLE') ? 'FOREIGN_TABLE' : 'WRITE_FAILED';
                items.forEach(it => entries.push({
                    env_var: it.env_var, ok: false, code, message: e.message,
                }));
                return { changed: false, entries, paths: [p], needs_restart: false };
            }

            const anyOk = entries.some(e => e.ok);
            return { changed, entries, paths: [p], needs_restart: changed && anyOk };
        },

        /** 只读探测。`items` 只需 `[{env_var}]`。 */
        async status(items) {
            const p = path();
            const out = { entries: [], present: [], code: null, message: null };
            let text;
            try {
                text = await readToml();
            } catch (e) {
                out.code = 'READ_FAILED';
                out.message = `读取执行机配置失败：${e.message}`;
                items.forEach(it => out.entries.push({
                    env_var: it.env_var, state: 'unknown', ok: false, code: 'READ_FAILED',
                    message: out.message,
                }));
                return out;
            }

            out.present = readManagedVars(text);
            const blocks = findManagedBlocks(text);
            const dup = blocks.length > 1;
            const foreign = hasForeignTable(text);
            // 同一张表被定义两次 → TOML 非法，codex 起不来。这种"看起来有块"绝不能算已注入
            if (dup || foreign) {
                out.code = dup ? 'DUPLICATE_BLOCK' : 'FOREIGN_TABLE';
                out.message = dup
                    ? `执行机配置里有 ${blocks.length} 个托管块，${MANAGED_TABLE} 被重复定义，`
                      + 'codex 会启动失败；需先清理再注入'
                    : `执行机配置里已存在非平台写入的 ${MANAGED_TABLE}，注入会被拒绝`;
            }
            out.legacy_blocks = blocks.filter(b => b.legacy).length;

            for (const it of items) {
                const there = out.present.includes(it.env_var);
                const ok = there && !dup && !foreign;
                out.entries.push({
                    env_var: it.env_var,
                    // 状态短语给页面用：有/无 + 是否健康
                    state: ok ? 'live' : (there ? 'written_but_broken' : 'absent'),
                    ok,
                    code: ok ? null : (dup ? 'DUPLICATE_BLOCK' : foreign ? 'FOREIGN_TABLE' : 'NOT_WRITTEN'),
                    message: ok ? `配置含 ${it.env_var}`
                        : (there ? `配置里有 ${it.env_var}，但整份配置当前不安全：${out.message}`
                            : `配置里没有 ${it.env_var}`),
                });
            }
            if (!out.message) {
                const n = out.entries.filter(e => e.ok).length;
                out.message = n ? `已注入（${n}/${items.length}）` : '未注入：执行机配置里没有平台托管的变量块';
            }
            return out;
        },

        /** 移除托管块（下线机器、清空映射时）。`items` 不使用。 */
        async revoke() {
            const p = path();
            try {
                const text = await readToml();
                const next = stripManagedBlock(text);
                if (next === text) return { ok: true, message: '托管块本来就不存在' };
                await writeRemote(p, next);
                await run(`chmod 600 ${fsguard.shq(p)} 2>/dev/null || true`);
                return { ok: true, message: '已移除托管块', changed: true };
            } catch (e) {
                return { ok: false, message: `移除失败：${e.message}` };
            }
        },
    };
}

module.exports = {
    create,
    // 纯函数导出供单测
    tomlString,
    findManagedBlocks,
    removeManagedBlocks,
    hasForeignTable,
    upsertManagedBlock,
    stripManagedBlock,
    readManagedVars,
    BLOCK_BEGIN,
    BLOCK_END,
    LEGACY_MARKERS,
    MANAGED_TABLE,
};
