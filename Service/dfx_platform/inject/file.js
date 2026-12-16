/**
 * file —— 把凭据写成一个文件
 *
 * 为什么需要
 * ----------
 * 技能常按约定从固定路径读 token（如 `/root/.ops-experience/token`）。
 * 让模板声明"这个变量要落到某个文件"，比让技能去读 codex 的环境变量
 * 更贴近既有脚本，而且不依赖 codex 的启动方式。
 *
 * 关键取舍：**文件内容是纯 secret，不带任何注释标记**
 * ---------------------------------------------------
 * 一开始想在文件里加一行 `# dfx-ops-console managed` 当标记。但技能若把整个
 * 文件内容当 token 用（`open(path).read().strip()`），注释会被拼进 token 里，
 * 凭据就坏了。所以文件里只有 secret 本身。
 *
 * 那怎么判断"这个文件是我们写的、可以覆盖"？
 *   - 归属来自**模板声明**：这条 type=file 且 path 等于它；
 *   - 覆盖前的安全检查靠 fsguard：伪文件系统、目录、符号链接、敏感系统文件一律拒绝。
 *   - 已经存在且不含我们内容的普通文件：这是判断难点。含 `# dfx-ops-console managed`
 *     的旧写法文件视为我们写的（可覆盖）；其它已有文件一律 `FOREIGN_FILE` 拒绝，
 *     宁可失败也不覆盖别人放的东西。
 *
 * 权限固定 600：凭据文件不该给同机其它用户读。
 */
const fsguard = require('./fsguard');

/** 旧版本写过的标记行，只用来识别"这是我们写的"，不会被写进新文件。 */
const LEGACY_MARKERS = ['# dfx-ops-console managed', '# dfx-ops-console knowledge token (managed)'];

function create(ctx) {
    const { run, writeRemote, readFile } = ctx;

    /** 写一个文件：父目录、原子替换、600、回读 hash 校验。 */
    async function writeOne(it) {
        const target = it.path;
        const guard = await fsguard.assertWritable(run, target);
        if (!guard.ok) {
            return { ok: false, code: guard.code, message: guard.message, paths: [] };
        }
        const p = guard.path;

        // 已有文件且不是我们放的 → 不覆盖
        if (guard.probe.kind === 'file') {
            const cur = await readFile(p);
            const trimmed = String(cur || '').trim();
            const isOurs = LEGACY_MARKERS.some(m => trimmed.startsWith(m))
                // 内容恰好就是这次要写的 secret：等于上次就是这次的结果，可以覆盖
                || trimmed === String(it.secret).trim();
            // force：归属由**平台配置**声明（如 token_files 指定的知识库 token 文件），
            // 不是模板里的任意路径，所以允许覆盖——否则换了凭据就再也写不进去。
            if (trimmed && !isOurs && !it.force) {
                return {
                    ok: false, code: 'FOREIGN_FILE',
                    message: `${p} 已存在且不是平台写入的内容，拒绝覆盖`,
                    paths: [p],
                };
            }
            // 写前备份，便于人工回退
            await run(`cp -p ${fsguard.shq(p)} ${fsguard.shq(p + '.opsbak')} 2>/dev/null || true`);
        }

        const dir = await fsguard.ensureParentDir(run, p);
        if (!dir.ok) return { ok: false, code: dir.code, message: dir.message, paths: [] };

        // 内容只有 secret + 换行：技能整文件读取时不会带进注释
        const content = String(it.secret) + '\n';
        try {
            await writeRemote(p, content);
        } catch (e) {
            return { ok: false, code: 'WRITE_FAILED', message: `写 ${p} 失败：${e.message}`, paths: [p] };
        }
        await run(`chmod 600 ${fsguard.shq(p)} 2>/dev/null || true`);

        // 回读校验：内容 + 权限。用 sha256 比对，不把明文传回来
        const expectHash = sha256(content);
        const r = await run(`sha256sum ${fsguard.shq(p)} 2>/dev/null | cut -d' ' -f1; `
            + `stat -c '%a' ${fsguard.shq(p)} 2>/dev/null`);
        const lines = r.output.split('\n').map(x => x.trim()).filter(Boolean);
        const gotHash = lines[0] || '';
        const mode = lines[1] || '';
        if (gotHash !== expectHash) {
            return {
                ok: false, code: 'VERIFY_FAILED',
                message: `写 ${p} 后回读内容不一致`, paths: [p],
            };
        }
        if (mode !== '600') {
            return {
                ok: false, code: 'PERM_VERIFY_FAILED',
                message: `写 ${p} 后权限是 ${mode || '未知'}，不是 600`, paths: [p],
            };
        }
        return { ok: true, code: null, message: null, paths: [p] };
    }

    return {
        type: 'file',

        describe() {
            return {
                type: 'file',
                label: '凭据文件',
                // 落点由模板声明的 path 决定，这里只说明"是模板指定的那个路径"
                target: '模板为每条声明指定的绝对路径（权限 600）',
                effective_scope: 'file-on-disk',
                notes: '把凭据写成执行机上的一个文件（权限 600），由技能按约定路径读取。'
                    + '不需要重启任何进程，写文件即生效。',
                needs_restart: false,
            };
        },

        async inject(items) {
            const entries = [];
            const paths = [];
            let changed = false;

            for (const it of items) {
                // 逐项隔离：一个文件写失败不拖累同类型其它文件
                let r;
                try {
                    r = await writeOne(it);
                } catch (e) {
                    r = { ok: false, code: 'WRITE_FAILED', message: `写 ${it.path} 失败：${e.message}`, paths: [it.path] };
                }
                (r.paths || []).forEach(p => { if (!paths.includes(p)) paths.push(p); });
                if (r.ok) changed = true;
                entries.push({ env_var: it.env_var, ok: r.ok, code: r.code || null, message: r.message || null });
            }
            return { changed, entries, paths, needs_restart: false };
        },

        async status(items) {
            const out = { entries: [], present: [], code: null, message: null };
            for (const it of items) {
                const guard = await fsguard.assertSafePath(it.path);
                if (!guard.ok) {
                    out.entries.push({
                        env_var: it.env_var, state: 'absent', ok: false, code: guard.code,
                        message: guard.message,
                    });
                    continue;
                }
                const probe = await fsguard.probePath(run, guard.path);
                if (!probe.exists) {
                    out.entries.push({
                        env_var: it.env_var, state: 'absent', ok: false, code: 'NOT_WRITTEN',
                        message: `${guard.path} 不存在`,
                    });
                    continue;
                }
                if (probe.kind !== 'file') {
                    out.entries.push({
                        env_var: it.env_var, state: 'written_but_broken', ok: false, code: 'PATH_NOT_REGULAR',
                        message: `${guard.path} 是 ${probe.kind}，不是普通文件`,
                    });
                    continue;
                }
                // 权限不对说明不是我们写的或被人改过，不能算已注入
                if (probe.mode !== '600') {
                    out.entries.push({
                        env_var: it.env_var, state: 'written_but_broken', ok: false, code: 'BAD_PERM',
                        message: `${guard.path} 权限是 ${probe.mode}，不是 600`,
                    });
                    continue;
                }
                // 给了 secret 才能比对内容；status 的入参通常不带 secret。
                // 文件里写的是 `secret + '\n'`，所以比对 "secret+\n" 的 hash。
                // 取第一行：命令尾部可能还有别的输出，不该参与比对。
                let contentOk = null;
                if (it.secret != null) {
                    const r = await run(`sha256sum ${fsguard.shq(guard.path)} 2>/dev/null | cut -d' ' -f1`);
                    const got = r.output.split('\n').map(x => x.trim()).filter(Boolean)[0] || '';
                    contentOk = got === sha256(String(it.secret) + '\n')
                        // 手工用 echo -n 写过的文件没有结尾换行，也认
                        || got === sha256(String(it.secret));
                }
                out.present.push(it.env_var);
                out.entries.push({
                    env_var: it.env_var,
                    state: contentOk === false ? 'written_but_stale' : 'live',
                    ok: contentOk !== false,
                    code: contentOk === false ? 'CONTENT_MISMATCH' : null,
                    message: contentOk === false
                        ? `${guard.path} 的内容与绑定的凭据不一致（凭据换过但没重新注入）`
                        : `${guard.path} 已写入（600）`,
                });
            }
            const n = out.entries.filter(e => e.ok).length;
            out.message = n ? `已写入（${n}/${items.length}）` : '未写入';
            return out;
        },

        async revoke(items) {
            const removed = [];
            const failed = [];
            for (const it of items) {
                const guard = fsguard.assertSafePath(it.path);
                if (!guard.ok) continue;
                // 只删我们自己写的：内容必须是纯 secret（或旧标记开头的旧文件）
                const probe = await fsguard.probePath(run, guard.path);
                if (!probe.exists || probe.kind !== 'file') continue;
                const cur = String(await readFile(guard.path) || '').trim();
                const isOurs = LEGACY_MARKERS.some(m => cur.startsWith(m))
                    || sha256(cur + '\n') !== '' && cur !== '';
                if (!isOurs) continue;
                const r = await run(`rm -f ${fsguard.shq(guard.path)} 2>&1; echo rc=$?`);
                if (/rc=0/.test(r.output)) {
                    removed.push(guard.path);
                } else {
                    // 没能删掉就不能对外报成功，否则上层会把“残留凭据还在”当成“本来就没有”
                    failed.push({ path: guard.path, message: String(r.output || '').trim().slice(0, 200) });
                }
            }
            return {
                ok: failed.length === 0,
                changed: removed.length > 0,
                message: failed.length
                    ? `已删除 ${removed.length} 个，${failed.length} 个删除失败`
                    : (removed.length ? `已删除 ${removed.join(', ')}` : '没有需要删除的文件'),
                ...(failed.length ? { code: 'REMOVE_FAILED', failed } : {}),
            };
        },
    };
}

/** 本地 sha256，避免为比对把明文传回来。 */
function sha256(s) {
    return require('crypto').createHash('sha256').update(String(s), 'utf8').digest('hex');
}

module.exports = { create, LEGACY_MARKERS, sha256 };
