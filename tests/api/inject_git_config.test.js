/**
 * git_config handler：写 ~/.git-credentials + 确保 helper=store。
 *
 * 最要紧的两条约束：
 *   1. **不覆盖别人的 helper**（manager/cache 是用户的选择，改成 store 会影响
 *      整台机器所有 git 操作）→ 报 GIT_HELPER_CONFLICT 且不写文件。
 *   2. **不抹掉别人的 host 行**（同一文件里可能有用户自己的其它凭据）。
 */
const gitConfig = require('../../Service/dfx_platform/inject/git_config');

/**
 * 造一个假远端：一个 credentials 文件 + 一个 helper 配置。
 * `git credential fill` 从文件里真取（模拟 git 的行为）。
 */
function fakeCtx({ helper = null, creds = null } = {}) {
    const state = { helper, creds };
    const match = (re, cmd) => { const m = re.exec(cmd); return m ? m[1] : null; };

    const run = jest.fn(async (cmd) => {
        // 读 helper
        if (cmd.includes('git config --global --get credential.helper')) {
            if (!state.helper) return { code: 0, output: 'rc=1', error: '' };
            return { code: 0, output: `${state.helper}\nrc=0`, error: '' };
        }
        // 设 helper
        if (/git config --global credential\.helper store/.test(cmd)) {
            state.helper = 'store';
            return { code: 0, output: 'rc=0', error: '' };
        }
        // git credential fill
        if (cmd.includes('git credential fill')) {
            const host = match(/host='([^']+)'/, cmd);
            const line = (state.creds || '').split('\n')
                .find(l => l.includes('@' + host));
            if (!line) return { code: 0, output: '', error: '' };
            const m = /^[a-z]+:\/\/([^:]+):([^@]+)@/.exec(line);
            return {
                code: 0,
                output: `protocol=https\nhost=${host}\nusername=${m ? decodeURIComponent(m[1]) : ''}\n`
                    + `password=${m ? decodeURIComponent(m[2]) : ''}\n`,
                error: '',
            };
        }
        if (cmd.includes('cp -p')) return { code: 0, output: '', error: '' };
        if (cmd.includes('chmod 600')) return { code: 0, output: '', error: '' };
        if (cmd.includes('rm -f')) { state.creds = null; return { code: 0, output: 'rc=0', error: '' }; }
        return { code: 0, output: '', error: '' };
    });

    const writeRemote = jest.fn(async (_p, content) => { state.creds = content; });
    const readFile = jest.fn(async () => state.creds || '');

    // ctx.home 是产品演进后的必填契约（resolveRuntimeHome 探到的 codex daemon HOME）：
    // 缺省时产品会退回 `cat "$HOME/.git-credentials"` 的退化路径，假远端读不到已有内容，
    // 于是 inject 覆写整个文件、status 恒 NOT_WRITTEN、revoke 删不掉行。
    return { ctx: { run, writeRemote, readFile, home: '/root', conf: {} }, state, run, writeRemote, readFile };
}

const ITEM = { env_var: 'OPS_GIT_TOKEN', host: 'gitlab.internal', secret: 'TOK3N', username: 'oauth2' };

describe('git_config.inject', () => {
    test('helper 为空 → 设为 store，并写入凭据行', async () => {
        const { ctx, state } = fakeCtx();
        const r = await gitConfig.create(ctx).inject([ITEM]);
        expect(r.entries[0].ok).toBe(true);
        expect(state.helper).toBe('store');
        expect(state.creds).toContain('https://oauth2:TOK3N@gitlab.internal');
        expect(r.needs_restart).toBe(false);       // git 是命令级，不用重启
    });

    test('helper 已是 store → 不动配置，只写凭据', async () => {
        const { ctx, run } = fakeCtx({ helper: 'store' });
        const r = await gitConfig.create(ctx).inject([ITEM]);
        expect(r.entries[0].ok).toBe(true);
        // 没有"设置 helper"的命令
        expect(run.mock.calls.some(c => /credential\.helper store/.test(c[0]))).toBe(false);
    });

    test('**helper 是 cache → 报冲突且绝不写文件**', async () => {
        const { ctx, state, writeRemote } = fakeCtx({ helper: 'cache' });
        const r = await gitConfig.create(ctx).inject([ITEM]);
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].code).toBe('GIT_HELPER_CONFLICT');
        expect(writeRemote).not.toHaveBeenCalled();
        expect(state.creds).toBeNull();
        expect(state.helper).toBe('cache');        // 原设置没被改
        // 说清后果，别只给个码
        expect(r.entries[0].message).toContain('cache');
        expect(r.entries[0].message).toContain('store');
    });

    test('**保留别人的 host 行**，只替换我们这条', async () => {
        const existing = 'https://a:1@github.com\nhttps://b:2@old-gitlab\n';
        const { ctx, state } = fakeCtx({ helper: 'store', creds: existing });
        await gitConfig.create(ctx).inject([ITEM]);
        expect(state.creds).toContain('@github.com');       // 别人的还在
        expect(state.creds).toContain('@old-gitlab');       // 不同 host 的也还在
        expect(state.creds).toContain('https://oauth2:TOK3N@gitlab.internal');
    });

    test('同 host 的旧行被替换（不是追加成两行）', async () => {
        const existing = 'https://old:OLD@gitlab.internal\n';
        const { ctx, state } = fakeCtx({ helper: 'store', creds: existing });
        await gitConfig.create(ctx).inject([ITEM]);
        const lines = state.creds.trim().split('\n').filter(l => l.includes('gitlab.internal'));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('TOK3N');
        expect(lines[0]).not.toContain('OLD');
    });

    test('回读：git credential fill 取不回密码 → VERIFY_FAILED', async () => {
        const { ctx, writeRemote } = fakeCtx({ helper: 'store' });
        // 模拟写了但 fill 读不到（如 helper 未生效）
        ctx.writeRemote = async () => {};
        writeRemote.mockImplementation(async () => {});
        const r = await gitConfig.create(ctx).inject([ITEM]);
        expect(r.entries[0].code).toBe('VERIFY_FAILED');
    });

    test('缺 host 的条目不写，单独报 NO_HOST', async () => {
        const { ctx, writeRemote } = fakeCtx({ helper: 'store' });
        const r = await gitConfig.create(ctx).inject([{ ...ITEM, host: '' }]);
        expect(r.entries[0].code).toBe('NO_HOST');
        expect(writeRemote).not.toHaveBeenCalled();
    });

    test('**逐项隔离**：一个 host 取不回不影响另一个', async () => {
        const { ctx } = fakeCtx({ helper: 'store' });
        const items = [
            { env_var: 'A', host: 'gitlab.internal', secret: 'T1', username: 'u' },
            { env_var: 'B', host: 'other.internal', secret: 'T2', username: 'u' },
        ];
        const r = await gitConfig.create(ctx).inject(items);
        expect(r.entries.find(e => e.env_var === 'A').ok).toBe(true);
        expect(r.entries.find(e => e.env_var === 'B').ok).toBe(true);
    });

    test('用户名缺省用 oauth2（GitLab token 的惯例）', async () => {
        const { ctx, state } = fakeCtx({ helper: 'store' });
        await gitConfig.create(ctx).inject([{ ...ITEM, username: '' }]);
        expect(state.creds).toContain('https://oauth2:');
    });

    test('describe 明确说 helper 冲突时不覆盖', () => {
        const { ctx } = fakeCtx();
        const d = gitConfig.create(ctx).describe();
        expect(d.effective_scope).toBe('git-command');
        expect(d.needs_restart).toBe(false);
        expect(d.notes).toContain('helper');
    });
});

describe('git_config.status', () => {
    test('host 行在 + helper=store + fill 能取回 → live', async () => {
        const { ctx } = fakeCtx({
            helper: 'store',
            creds: 'https://oauth2:TOK3N@gitlab.internal\n',
        });
        const r = await gitConfig.create(ctx).status([ITEM]);
        expect(r.entries[0].ok).toBe(true);
        expect(r.entries[0].state).toBe('live');
    });

    test('**helper 不是 store** → 不算已注入，并说明原因', async () => {
        const { ctx } = fakeCtx({
            helper: 'cache',
            creds: 'https://oauth2:TOK3N@gitlab.internal\n',
        });
        const r = await gitConfig.create(ctx).status([ITEM]);
        expect(r.entries[0].ok).toBe(false);
        expect(r.code).toBe('GIT_HELPER_CONFLICT');
        expect(r.message).toContain('store');
    });

    test('helper 未设 → NO_HELPER', async () => {
        const { ctx } = fakeCtx({ creds: 'https://oauth2:TOK3N@gitlab.internal\n' });
        const r = await gitConfig.create(ctx).status([ITEM]);
        expect(r.code).toBe('NO_HELPER');
    });

    test('没有该 host 的行 → absent', async () => {
        const { ctx } = fakeCtx({ helper: 'store', creds: 'https://a:1@other\n' });
        const r = await gitConfig.create(ctx).status([ITEM]);
        expect(r.entries[0].state).toBe('absent');
        expect(r.entries[0].code).toBe('NOT_WRITTEN');
    });

    test('行在但密码与绑定不一致 → CONTENT_MISMATCH', async () => {
        const { ctx } = fakeCtx({
            helper: 'store',
            creds: 'https://oauth2:OLD@gitlab.internal\n',
        });
        const r = await gitConfig.create(ctx).status([ITEM]);
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].code).toBe('CONTENT_MISMATCH');
    });

    test('status 不发写命令', async () => {
        const { ctx, writeRemote } = fakeCtx({ helper: 'store', creds: 'https://oauth2:TOK3N@gitlab.internal\n' });
        await gitConfig.create(ctx).status([ITEM]);
        expect(writeRemote).not.toHaveBeenCalled();
    });
});

describe('git_config.revoke', () => {
    test('删掉对应 host 行，其它行保留', async () => {
        const { ctx, state } = fakeCtx({
            helper: 'store',
            creds: 'https://a:1@github.com\nhttps://oauth2:T@gitlab.internal\n',
        });
        const r = await gitConfig.create(ctx).revoke([ITEM]);
        expect(r.changed).toBe(true);
        expect(state.creds).toContain('@github.com');
        expect(state.creds).not.toContain('gitlab.internal');
    });

    test('没有该 host 时如实说没东西可删', async () => {
        const { ctx } = fakeCtx({ helper: 'store', creds: 'https://a:1@github.com\n' });
        const r = await gitConfig.create(ctx).revoke([ITEM]);
        expect(r.changed).toBe(false);
    });

    test('删光后文件被移除（不留空文件）', async () => {
        const { ctx, state } = fakeCtx({
            helper: 'store',
            creds: 'https://oauth2:T@gitlab.internal\n',
        });
        await gitConfig.create(ctx).revoke([ITEM]);
        expect(state.creds).toBeNull();
    });
});
