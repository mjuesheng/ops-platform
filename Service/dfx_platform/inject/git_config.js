/**
 * git_config —— 把凭据写进 `~/.git-credentials`
 *
 * 为什么需要
 * ----------
 * 技能经常要 clone/push 内网 GitLab。把 token 交给 git 的凭据系统，
 * 技能里就能直接 `git clone https://host/...` 而不必自己管 token。
 *
 * 生效条件（两条都满足才行）
 * --------------------------
 * 1. `~/.git-credentials` 里有一行 `https://<user>:<secret>@<host>`
 * 2. `git config --global credential.helper` 是 `store`
 *
 * 关于 helper：**不覆盖别人的设置**
 * ---------------------------------
 * helper 是全局配置，可能是 `manager`、`cache`、或某个自定义脚本。平台把它改成
 * `store` 会影响这台机器上所有 git 操作——这是用户自己该决定的事。
 * 所以：
 *   - 空 → 设为 `store`（没有选择时，store 是能用上的最小改动）
 *   - 已经是 `store` → 不动
 *   - 是别的值 → 报 `GIT_HELPER_CONFLICT` **不写文件**，让人决定
 *
 * 为什么按 host 去重而不是整文件重写
 * ----------------------------------
 * `~/.git-credentials` 可能已经有用户自己的其它 host 行。整文件重写会把它们
 * 抹掉，所以只替换/追加**我们这个 host** 的那一行，其余原样保留。
 *
 * 不需要重启：git 是命令级调用，每次自己读这些文件。
 */
const fsguard = require('./fsguard');

/** 只接受 https（store 格式里也支持其它 scheme，但我们的场景是内网 https）。 */
const SCHEME = 'https';

function create(ctx) {
    const { run, writeRemote, readFile } = ctx;

    // 读写必须用**同一个绝对路径**。
    //
    // 原来这里写死 `'"$HOME/.git-credentials"'`：
    //   - 读走 readFile(单引号包裹) → $HOME 和双引号都成字面量 → cat 恒失败 → 读到空串；
    //   - 写走 scp，落到的是 **SSH 用户**的 HOME（/root），而 codex daemon 的 HOME 可能是 /config。
    // 两个位置不一致的后果：status 永远显示「未注入」、inject 把整文件覆写成只剩本次 host、
    // revoke 删不掉任何行。
    //
    // 现在统一以 ctx.home（resolveRuntimeHome 探到的 codex daemon HOME）为根，
    // 读、写、备份、chmod、rm 全部指向 `${home}/.git-credentials`。
    const homeDir = ctx.home ? String(ctx.home).replace(/\/+$/, '') : null;
    /** 对外展示与实际读写的绝对路径；home 未知时退回 `$HOME` 形式（仅用于 shell） */
    const credPath = homeDir ? `${homeDir}/.git-credentials` : '$HOME/.git-credentials';
    /** shell 命令里引用凭据路径（绝对路径要加引号，`$HOME` 形式必须留给 shell 展开） */
    const credShell = () => (homeDir ? fsguard.shq(credPath) : '"$HOME/.git-credentials"');
    /** 读凭据文件：home 已知走 readFile（内部会正确引用），未知时直接让 shell 展开 $HOME */
    const readCred = async () => {
        if (homeDir) return String(await readFile(credPath) || '');
        const r = await run('cat "$HOME/.git-credentials" 2>/dev/null || true');
        return r.output || '';
    };

    /** 读 helper；返回 {ok, helper, raw} */
    async function readHelper() {
        const r = await run('git config --global --get credential.helper 2>/dev/null; echo "rc=$?"');
        const m = /rc=(\d+)/.exec(r.output);
        const rc = m ? Number(m[1]) : 1;
        const helper = r.output.replace(/rc=\d+\s*$/, '').trim();
        // rc=1 且无输出 = 没设过（不是错误）
        if (rc !== 0 && rc !== 1) {
            return { ok: false, helper: null, message: `读取 credential.helper 失败（rc=${rc}）` };
        }
        return { ok: true, helper: helper || null };
    }

    /**
     * 确保 helper 是 store。返回 changed 表示是否动过全局配置。
     * @returns {Promise<{ok:boolean, changed?:boolean, code?:string, message?:string}>}
     */
    async function ensureHelper() {
        const cur = await readHelper();
        if (!cur.ok) return cur;
        if (!cur.helper) {
            const r = await run('git config --global credential.helper store 2>&1; echo rc=$?');
            if (!/rc=0/.test(r.output)) {
                return { ok: false, code: 'HELPER_WRITE_FAILED', message: `设置 credential.helper 失败：${r.output.slice(0, 200)}` };
            }
            return { ok: true, changed: true, message: 'credential.helper 原为空，已设为 store' };
        }
        if (cur.helper === 'store') return { ok: true, changed: false, message: 'credential.helper 已是 store' };
        return {
            ok: false, code: 'GIT_HELPER_CONFLICT',
            message: `执行机的 credential.helper 是 "${cur.helper}"，不是 store。`
                + '改成 store 会影响这台机器上所有 git 操作，平台不代改；'
                + '请人工确认后再注入',
        };
    }

    /** 一行凭据的规范形式。 */
    function credLine(it) {
        const user = it.username || 'oauth2';
        return `${SCHEME}://${encodeURIComponent(user)}:${encodeURIComponent(it.secret)}@${it.host}`;
    }

    /** 从一行凭据里取 host（用来去重）。 */
    function lineHost(line) {
        const m = /^[a-z]+:\/\/(?:[^@/]*@)?([^/]+)/i.exec(String(line).trim());
        return m ? m[1] : null;
    }

    return {
        type: 'git_config',

        describe() {
            return {
                type: 'git_config',
                label: 'git 凭据',
                target: '~/.git-credentials（+ credential.helper=store）',
                effective_scope: 'git-command',
                notes: '写入 ~/.git-credentials 并确保 credential.helper=store，'
                    + '之后执行机上的 git clone/push 自动带凭据。不改动已有的其它 host 行；'
                    + '若 helper 是别的值会报冲突而不是覆盖。无需重启。',
                needs_restart: false,
            };
        },

        async inject(items) {
            const entries = [];
            if (!items.length) return { changed: false, entries, paths: [], needs_restart: false };

            // helper 是全局的：一份不对，全部都不能写（写了也读不到）
            const helper = await ensureHelper();
            if (!helper.ok) {
                items.forEach(it => entries.push({
                    env_var: it.env_var, ok: false, code: helper.code || 'GIT_HELPER_FAILED',
                    message: helper.message,
                }));
                return { changed: false, entries, paths: [credPath], needs_restart: false };
            }

            let changed = helper.changed === true;
            const paths = [credPath];

            // 逐项构造：同一 host 多变量时后者覆盖前者，正常情况一个 host 一个 token
            const byHost = new Map();
            for (const it of items) {
                if (!it.host) {
                    entries.push({
                        env_var: it.env_var, ok: false, code: 'NO_HOST',
                        message: 'git 凭据需要知道 host，但绑定里没有',
                    });
                    continue;
                }
                if (!it.secret) {
                    entries.push({
                        env_var: it.env_var, ok: false, code: 'NO_CREDENTIAL',
                        message: '没有可用的凭据',
                    });
                    continue;
                }
                byHost.set(it.host, it);
            }
            if (!byHost.size) {
                return { changed, entries, paths, needs_restart: false };
            }

            try {
                // 读现有文件（可能不存在）
                const existing = await readCred();
                const lines = existing.split('\n').filter(l => l.trim() !== '');
                const kept = [];
                const removedHosts = [];
                for (const l of lines) {
                    const h = lineHost(l);
                    if (h && byHost.has(h)) { removedHosts.push(h); continue; }  // 我们的 host：换掉
                    kept.push(l);
                }
                // 保留用户自己的其它 host，行尾加我们的
                const ours = [...byHost.values()].map(credLine);
                const next = kept.concat(ours).join('\n') + '\n';

                if (next !== existing) {
                    if (existing) {
                        await run(`cp -p ${credShell()} ${credShell()}.opsbak 2>/dev/null || true`);
                    }
                    await writeRemote(credPath, next);
                    await run(`chmod 600 ${credShell()} 2>/dev/null || true`);
                    changed = true;
                }

                // 回读校验：`git credential fill` 能取回 password 才算真生效
                for (const [host, it] of byHost.entries()) {
                    const out = await run(
                        `printf 'protocol=https\\nhost=${fsguard.shq(host)}\\n\\n' `
                        + '| git credential fill 2>/dev/null');
                    const gotPw = (/^password=(.*)$/m.exec(out.output) || [])[1];
                    if (gotPw === undefined) {
                        entries.push({
                            env_var: it.env_var, ok: false, code: 'VERIFY_FAILED',
                            message: `写入后 git credential fill 取不到 ${host} 的密码`
                                + '（可能 helper 未生效或 git 版本不支持）',
                        });
                    } else if (gotPw.trim() !== String(it.secret).trim()) {
                        entries.push({
                            env_var: it.env_var, ok: false, code: 'VERIFY_FAILED',
                            message: `${host} 取回的密码与本次写入的不一致（另有一行同 host 的旧凭据？）`,
                        });
                    } else {
                        entries.push({ env_var: it.env_var, ok: true, code: null, message: null });
                    }
                }
            } catch (e) {
                for (const it of byHost.values()) {
                    entries.push({
                        env_var: it.env_var, ok: false, code: 'WRITE_FAILED',
                        message: `写 ~/.git-credentials 失败：${e.message}`,
                    });
                }
                return { changed: false, entries, paths, needs_restart: false };
            }

            return { changed, entries, paths, needs_restart: false };
        },

        async status(items) {
            const out = { entries: [], present: [], code: null, message: null };
            const helper = await readHelper();
            if (!helper.ok) {
                out.code = 'READ_FAILED';
                out.message = helper.message;
            } else if (helper.helper !== 'store') {
                out.code = helper.helper ? 'GIT_HELPER_CONFLICT' : 'NO_HELPER';
                out.message = helper.helper
                    ? `credential.helper 是 "${helper.helper}"，不是 store，凭据不会被读取`
                    : 'credential.helper 未设置，凭据不会被读取';
            }

            const existing = await readCred();
            const hosts = new Set(existing.split('\n').map(lineHost).filter(Boolean));

            for (const it of items) {
                const hasHost = !!it.host && hosts.has(it.host);
                let ok = hasHost && out.code == null;
                let msg = hasHost ? `${it.host} 有凭据行` : `~/.git-credentials 里没有 ${it.host || '（未指定 host）'}`;
                let code = hasHost ? null : 'NOT_WRITTEN';

                // 给了 secret 才回查 git 是否真能取到（更硬的判据）
                if (hasHost && it.secret != null) {
                    const r = await run(
                        `printf 'protocol=https\\nhost=${fsguard.shq(it.host)}\\n\\n' `
                        + '| git credential fill 2>/dev/null');
                    const gotPw = (/^password=(.*)$/m.exec(r.output) || [])[1];
                    if (gotPw === undefined || gotPw.trim() !== String(it.secret).trim()) {
                        ok = false;
                        code = 'CONTENT_MISMATCH';
                        msg = `${it.host} 的凭据行与当前绑定不一致`;
                    }
                }
                if (ok) out.present.push(it.env_var);
                out.entries.push({
                    env_var: it.env_var,
                    state: ok ? 'live' : (hasHost ? 'written_but_broken' : 'absent'),
                    ok, code, message: msg,
                });
            }
            if (!out.message) {
                const n = out.entries.filter(e => e.ok).length;
                out.message = n ? `已注入（${n}/${items.length}）` : '未注入';
            }
            return out;
        },

        async revoke(items) {
            const existing = await readCred();
            if (!existing) return { ok: true, changed: false, message: '~/.git-credentials 不存在' };
            const hosts = new Set(items.map(i => i.host).filter(Boolean));
            const lines = existing.split('\n').filter(l => l.trim() !== '');
            const kept = lines.filter(l => {
                const h = lineHost(l);
                return !(h && hosts.has(h));
            });
            if (kept.length === lines.length) {
                return { ok: true, changed: false, message: '没有需要删除的凭据行' };
            }
            const next = kept.length ? kept.join('\n') + '\n' : '';
            if (!next) {
                await run(`rm -f ${credShell()} 2>&1; echo rc=$?`);
            } else {
                await writeRemote(credPath, next);
                await run(`chmod 600 ${credShell()} 2>/dev/null || true`);
            }
            return { ok: true, changed: true, message: '已删除对应 host 的凭据行（其它 host 保留）' };
        },
    };
}

module.exports = { create, SCHEME };
