/**
 * system_env handler：写 /etc/profile.d，但"已注入"必须看进程真拿到没有。
 *
 * 这是最容易撒谎的类型：文件写着 `export X=1`，看起来一切正常，但 codex
 * 继承的是 daemon 的环境，daemon 从不重读 profile.d —— 变量根本没进进程。
 * 之前 codex 挂掉那次就是因为"文件有内容"被当成了"进程真拿到"。
 * 所以这里逐条钉住：**只写文件不算注入**。
 */
const sysEnv = require('../../Service/dfx_platform/inject/system_env');

function fakeCtx({ file = null, pid = '1234', liveVars = [] } = {}) {
    const state = { file, pid, live: new Set(liveVars) };
    const cmdLog = [];

    const run = jest.fn(async (cmd) => {
        cmdLog.push(cmd);
        // probePath（fsguard 用）
        if (cmd.startsWith('if [ -L')) {
            if (!state.file) return { code: 0, output: 'kind=none', error: '' };
            return { code: 0, output: 'kind=file\nmode=600 size=100', error: '' };
        }
        if (cmd.includes('mkdir -p')) return { code: 0, output: 'rc=0', error: '' };
        if (cmd.includes('cp -p')) return { code: 0, output: '', error: '' };
        if (cmd.includes('chmod 600')) return { code: 0, output: '', error: '' };
        if (cmd.includes('pgrep -f')) return { code: 0, output: state.pid || '', error: '' };
        if (cmd.includes('/environ')) {
            const m = /grep -c '\^([A-Za-z_][A-Za-z0-9_]*)=/.exec(cmd);
            const name = m ? m[1] : '';
            return { code: 0, output: state.live.has(name) ? '1' : '0', error: '' };
        }
        if (cmd.includes('rm -f')) { state.file = null; return { code: 0, output: 'rc=0', error: '' }; }
        if (cmd.startsWith('cat ')) return { code: 0, output: state.file || '', error: '' };
        return { code: 0, output: '', error: '' };
    });

    const writeRemote = jest.fn(async (_p, content) => { state.file = content; });
    const readFile = jest.fn(async () => state.file || '');

    return { ctx: { run, writeRemote, readFile, conf: {} }, state, run, writeRemote, cmdLog };
}

const ITEM = { env_var: 'OPS_SYS_TOKEN', secret: 'SYSTOK' };

describe('system_env.inject', () => {
    test('写入 profile.d，但**绝不报成功**（进程还没拿到）', async () => {
        const { ctx, state } = fakeCtx();
        const r = await sysEnv.create(ctx).inject([ITEM]);

        expect(state.file).toContain('export OPS_SYS_TOKEN="SYSTOK"');
        // **关键**：写文件成功 ≠ 注入成功
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].code).toBe('WRITTEN_NOT_LIVE');
        expect(r.entries[0].message).toContain('重启 daemon');
        // 需要重启，且是 daemon 级
        expect(r.needs_restart).toBe(true);
        expect(r.restart_scope).toBe('daemon');
    });

    test('托管块 + 整块替换，重复注入不产生两份', async () => {
        const { ctx, state } = fakeCtx();
        const h = sysEnv.create(ctx);
        await h.inject([ITEM]);
        const first = state.file;
        await h.inject([ITEM, { env_var: 'B', secret: 'v2' }]);
        expect(state.file).toBe(sysEnv.upsertManagedBlock(first, [
            { env_var: ITEM.env_var, secret: 'SYSTOK' },
            { env_var: 'B', secret: 'v2' },
        ]));
        // 只有一个托管块
        expect(sysEnv.findManagedBlocks(state.file)).toHaveLength(1);
        expect(state.file).toContain('export B="v2"');
    });

    test('值里的引号/美元符被转义，不会破坏 shell', async () => {
        const { ctx, state } = fakeCtx();
        await sysEnv.create(ctx).inject([{ env_var: 'V', secret: 'a"b$c`d\\e' }]);
        // 双引号内的 $ ` " \ 都必须转义，否则会被 shell 展开
        expect(state.file).toContain('export V="a\\"b\\$c\\`d\\\\e"');
    });

    test('写失败时如实报 WRITE_FAILED', async () => {
        const { ctx } = fakeCtx();
        ctx.writeRemote = async () => { throw new Error('disk full'); };
        const r = await sysEnv.create(ctx).inject([ITEM]);
        expect(r.entries[0].code).toBe('WRITE_FAILED');
        expect(r.entries[0].message).toContain('disk full');
    });

    test('describe 标出危险与 daemon 级重启', () => {
        const { ctx } = fakeCtx();
        const d = sysEnv.create(ctx).describe();
        expect(d.restart_scope).toBe('daemon');
        expect(d.dangerous).toBe(true);
        expect(d.notes).toContain('中断');
    });
});

describe('system_env.status：三层判定', () => {
    test('文件没写 → absent', async () => {
        const { ctx } = fakeCtx();
        const r = await sysEnv.create(ctx).status([ITEM]);
        expect(r.entries[0].state).toBe('absent');
        expect(r.entries[0].code).toBe('NOT_WRITTEN');
    });

    test('**只写了文件、进程没拿到 → written_not_live，绝不算已注入**', async () => {
        const file = sysEnv.upsertManagedBlock('', [{ env_var: ITEM.env_var, secret: 'SYSTOK' }]);
        const { ctx } = fakeCtx({ file, pid: '1234', liveVars: [] });
        const r = await sysEnv.create(ctx).status([ITEM]);
        expect(r.injected).toBeUndefined();       // handler 不出这个字段，主流程判断
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].state).toBe('written_not_live');
        expect(r.entries[0].code).toBe('WRITTEN_NOT_LIVE');
        expect(r.entries[0].message).toContain('重启 daemon');
        expect(r.present).toEqual([]);
    });

    test('/proc/<codex_pid>/environ 真有 → live（唯一算数的判据）', async () => {
        const file = sysEnv.upsertManagedBlock('', [{ env_var: ITEM.env_var, secret: 'SYSTOK' }]);
        const { ctx } = fakeCtx({ file, pid: '9999', liveVars: ['OPS_SYS_TOKEN'] });
        const r = await sysEnv.create(ctx).status([ITEM]);
        expect(r.entries[0].ok).toBe(true);
        expect(r.entries[0].state).toBe('live');
        expect(r.entries[0].message).toContain('9999');
        expect(r.present).toEqual(['OPS_SYS_TOKEN']);
    });

    test('读的是 codex 进程的 environ（不是 daemon、不是当前 shell）', async () => {
        const file = sysEnv.upsertManagedBlock('', [{ env_var: ITEM.env_var, secret: 'x' }]);
        const { ctx, cmdLog } = fakeCtx({ file, pid: '4242' });
        await sysEnv.create(ctx).status([ITEM]);
        expect(cmdLog.some(c => c.includes('/proc/') && c.includes('4242'))).toBe(true);
        expect(cmdLog.some(c => c.includes('codex app-server'))).toBe(true);
    });

    test('找不到 codex 进程时不算已注入（无从证明）', async () => {
        const file = sysEnv.upsertManagedBlock('', [{ env_var: ITEM.env_var, secret: 'x' }]);
        const { ctx } = fakeCtx({ file, pid: null });
        const r = await sysEnv.create(ctx).status([ITEM]);
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].state).toBe('written_not_live');
    });

    test('status 不发写命令', async () => {
        const file = sysEnv.upsertManagedBlock('', [{ env_var: ITEM.env_var, secret: 'x' }]);
        const { ctx, writeRemote } = fakeCtx({ file, liveVars: ['OPS_SYS_TOKEN'] });
        await sysEnv.create(ctx).status([ITEM]);
        expect(writeRemote).not.toHaveBeenCalled();
    });
});

describe('system_env 纯函数', () => {
    test('托管块只有一个 begin/end', () => {
        const t = sysEnv.upsertManagedBlock('', [{ env_var: 'A', secret: '1' }]);
        expect(t.split(sysEnv.BLOCK_BEGIN)).toHaveLength(2);
        expect(t.split(sysEnv.BLOCK_END)).toHaveLength(2);
    });

    test('块外内容原样保留', () => {
        const existing = '# user line\nexport KEEP=1\n';
        const t = sysEnv.upsertManagedBlock(existing, [{ env_var: 'A', secret: '1' }]);
        expect(t).toContain('# user line');
        expect(t).toContain('export KEEP=1');
    });

    test('多次 upsert 不会堆叠块', () => {
        let t = sysEnv.upsertManagedBlock('', [{ env_var: 'A', secret: '1' }]);
        t = sysEnv.upsertManagedBlock(t, [{ env_var: 'B', secret: '2' }]);
        t = sysEnv.upsertManagedBlock(t, [{ env_var: 'C', secret: '3' }]);
        expect(sysEnv.findManagedBlocks(t)).toHaveLength(1);
        expect(t).toContain('export C="3"');
        expect(t).not.toContain('export A=');        // 整块替换，旧的摘掉
    });

    test('readManagedVars 只认 export 形式的变量名', () => {
        const t = sysEnv.upsertManagedBlock('', [{ env_var: 'A', secret: '1' }, { env_var: 'B', secret: '2' }]);
        expect(sysEnv.readManagedVars(t)).toEqual(['A', 'B']);
    });

    test('stripManagedBlock 摘掉块、留块外内容', () => {
        const t = sysEnv.upsertManagedBlock('# keep\n', [{ env_var: 'A', secret: '1' }]);
        const s = sysEnv.stripManagedBlock(t);
        expect(s).toContain('# keep');
        expect(s).not.toContain('OPS');
        expect(s).not.toContain(sysEnv.BLOCK_BEGIN);
    });
});
