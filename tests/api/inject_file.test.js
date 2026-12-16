/**
 * file handler：把凭据写成一个文件。
 *
 * 重点是两件容易被忽略的事：
 *   1. 文件内容**只有 secret**，不带任何注释标记 —— 技能若整文件读成 token，
 *      注释会把凭据弄坏。
 *   2. 已存在的、不是平台放的文件**拒绝覆盖** —— 宁可失败，也不要冲掉别人
 *      精心写的东西。
 */
const fileHandler = require('../../Service/dfx_platform/inject/file');
const g = require('../../Service/dfx_platform/inject/fsguard');

/** 造一个能在内存里模拟远端文件系统的 ctx。 */
function fakeCtx(initial = {}) {
    const files = new Map(Object.entries(initial));   // path → {content, mode, kind}
    const calls = [];

    const run = jest.fn(async (cmd) => {
        calls.push(cmd);
        // probePath：kind / mode / size
        if (cmd.startsWith('if [ -L')) {
            const m = /if \[ -L '([^']+)' \]/.exec(cmd);
            const p = m ? m[1] : '';
            const f = files.get(p);
            if (!f) return { code: 0, output: 'kind=none', error: '' };
            const size = Buffer.byteLength(f.content || '', 'utf8');
            return { code: 0, output: `kind=${f.kind || 'file'}\nmode=${f.mode || '644'} size=${size}`, error: '' };
        }
        if (cmd.includes('mkdir -p')) return { code: 0, output: 'rc=0', error: '' };
        if (cmd.includes('cp -p')) return { code: 0, output: '', error: '' };
        if (cmd.includes('chmod 600')) return { code: 0, output: '', error: '' };
        if (cmd.includes('sha256sum')) {
            // 真实命令是 `sha256sum … | cut -d' ' -f1; stat -c '%a' …`，
            // 但 inject 路径会把两行都读出来（hash 和权限），status 路径只 trim 第一行。
            // 这里就按两行返回，和真实输出一致。
            const m = /sha256sum '([^']+)'/.exec(cmd);
            const p = m ? m[1] : '';
            const f = files.get(p);
            const hash = f ? fileHandler.sha256(f.content) : '';
            const mode = f ? (f.mode || '644') : '';
            return { code: 0, output: `${hash}\n${mode}\n`, error: '' };
        }
        if (cmd.includes('rm -f')) {
            const m = /rm -f '([^']+)'/.exec(cmd);
            if (m) files.delete(m[1]);
            return { code: 0, output: 'rc=0', error: '' };
        }
        if (cmd.startsWith('cat ')) {
            const m = /cat '([^']+)'/.exec(cmd);
            const f = m ? files.get(m[1]) : null;
            return { code: 0, output: f ? f.content : '', error: '' };
        }
        return { code: 0, output: '', error: '' };
    });

    // 默认模拟 chmod 生效：写进去就是 600（个别用例会覆盖成 644 模拟失败）
    const writeRemote = jest.fn(async (path, content) => {
        files.set(path, { content, mode: '600', kind: 'file' });
    });

    const readFile = jest.fn(async (path) => {
        const f = files.get(path);
        return f ? f.content : '';
    });

    return {
        ctx: { run, writeRemote, readFile, conf: {}, cloudIp: 'h', password: 'p' },
        files, calls, run, writeRemote, readFile,
    };
}

const ITEM = { env_var: 'OPS_WIKI_TOKEN', path: '/root/.ops-experience/token', secret: 'S3CR3T' };

describe('file.inject', () => {
    test('写入成功：600、内容回读一致、无注释标记', async () => {
        const { ctx, files, run } = fakeCtx();
        const h = fileHandler.create(ctx);
        const r = await h.inject([ITEM]);

        expect(r.entries[0].ok).toBe(true);
        expect(r.changed).toBe(true);
        expect(r.needs_restart).toBe(false);      // 文件类型不用重启
        expect(r.paths).toEqual(['/root/.ops-experience/token']);

        const f = files.get('/root/.ops-experience/token');
        // **关键**：内容就是 secret + 换行，没有别的
        expect(f.content).toBe('S3CR3T\n');
        expect(f.content).not.toContain('#');
        // 权限被设成 600
        expect(run.mock.calls.some(c => c[0].includes('chmod 600'))).toBe(true);
    });

    test('父目录会被 mkdir -p 建出来', async () => {
        const { ctx, run } = fakeCtx();
        const h = fileHandler.create(ctx);
        await h.inject([ITEM]);
        const mk = run.mock.calls.map(c => c[0]).find(c => c.includes('mkdir -p'));
        expect(mk).toBeTruthy();
        expect(mk).toContain('/root/.ops-experience');
    });

    test('**已存在且不是我们写的** → FOREIGN_FILE，不覆盖', async () => {
        const existing = { '/root/.ops-experience/token': { content: 'user own secret\n', mode: '600' } };
        const { ctx, files, writeRemote } = fakeCtx(existing);
        const h = fileHandler.create(ctx);
        const r = await h.inject([ITEM]);
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].code).toBe('FOREIGN_FILE');
        expect(writeRemote).not.toHaveBeenCalled();
        expect(files.get('/root/.ops-experience/token').content).toBe('user own secret\n');
    });

    test('已存在但内容恰好是本次的 secret → 视为我们写的，可覆盖（幂等）', async () => {
        const { ctx } = fakeCtx({ '/root/.ops-experience/token': { content: 'S3CR3T\n', mode: '600' } });
        const h = fileHandler.create(ctx);
        const r = await h.inject([ITEM]);
        expect(r.entries[0].ok).toBe(true);
    });

    test('旧版带标记的文件可被接管覆盖', async () => {
        const legacy = { '/root/.ops-experience/token': { content: '# dfx-ops-console managed\nold\n', mode: '600' } };
        const { ctx } = fakeCtx(legacy);
        const h = fileHandler.create(ctx);
        const r = await h.inject([ITEM]);
        expect(r.entries[0].ok).toBe(true);
    });

    test('**危险路径**被拒，一个命令都不发', async () => {
        const { ctx, run } = fakeCtx();
        const h = fileHandler.create(ctx);
        const r = await h.inject([{ ...ITEM, path: '/etc/shadow' }]);
        expect(r.entries[0].code).toBe('PATH_PROTECTED');
        expect(run).not.toHaveBeenCalled();
    });

    test('符号链接被拒（运行时检查）', async () => {
        const { ctx } = fakeCtx({ '/root/.ops-experience/token': { kind: 'symlink', content: '' } });
        const h = fileHandler.create(ctx);
        const r = await h.inject([ITEM]);
        expect(r.entries[0].code).toBe('PATH_SYMLINK');
    });

    test('**逐项隔离**：一个文件失败不影响同类型其它文件', async () => {
        const { ctx } = fakeCtx({
            '/root/b': { content: 'not ours\n', mode: '600' },
        });
        const h = fileHandler.create(ctx);
        const r = await h.inject([
            { env_var: 'A', path: '/root/a', secret: 'va' },
            { env_var: 'B', path: '/root/b', secret: 'vb' },     // 会被 FOREIGN_FILE 拒
            { env_var: 'C', path: '/root/c', secret: 'vc' },
        ]);
        expect(r.entries.find(e => e.env_var === 'A').ok).toBe(true);
        expect(r.entries.find(e => e.env_var === 'B').code).toBe('FOREIGN_FILE');
        expect(r.entries.find(e => e.env_var === 'C').ok).toBe(true);
    });

    test('回读内容不一致 → VERIFY_FAILED', async () => {
        const { ctx, writeRemote } = fakeCtx();
        // 模拟"写了但没落盘"：writeRemote 什么都不做
        writeRemote.mockImplementation(async () => {});
        const h = fileHandler.create(ctx);
        const r = await h.inject([ITEM]);
        expect(r.entries[0].code).toBe('VERIFY_FAILED');
    });

    test('回读权限不是 600 → PERM_VERIFY_FAILED', async () => {
        const { ctx, files } = fakeCtx();
        const h = fileHandler.create(ctx);
        // writeRemote 写入后把 mode 置成 644，模拟 chmod 不生效
        ctx.writeRemote = async (p, c) => files.set(p, { content: c, mode: '644', kind: 'file' });
        const r = await fileHandler.create(ctx).inject([ITEM]);
        expect(r.entries[0].code).toBe('PERM_VERIFY_FAILED');
    });

    test('空列表不动任何文件', async () => {
        const { ctx, run } = fakeCtx();
        const h = fileHandler.create(ctx);
        const r = await h.inject([]);
        expect(r.changed).toBe(false);
        expect(run).not.toHaveBeenCalled();
    });

    test('describe 说明不需要重启', () => {
        const { ctx } = fakeCtx();
        const d = fileHandler.create(ctx).describe();
        expect(d.type).toBe('file');
        expect(d.needs_restart).toBe(false);
        expect(d.effective_scope).toBe('file-on-disk');
    });
});

describe('file.status', () => {
    test('文件在、600、内容一致 → live', async () => {
        const { ctx } = fakeCtx({ '/root/.ops-experience/token': { content: 'S3CR3T\n', mode: '600' } });
        const h = fileHandler.create(ctx);
        const r = await h.status([ITEM]);
        expect(r.entries[0].ok).toBe(true);
        expect(r.entries[0].state).toBe('live');
        expect(r.present).toEqual(['OPS_WIKI_TOKEN']);
    });

    test('文件不存在 → absent', async () => {
        const { ctx } = fakeCtx();
        const r = await fileHandler.create(ctx).status([ITEM]);
        expect(r.entries[0].state).toBe('absent');
        expect(r.entries[0].code).toBe('NOT_WRITTEN');
    });

    test('**权限不是 600** → 不算已注入', async () => {
        const { ctx } = fakeCtx({ '/root/.ops-experience/token': { content: 'S3CR3T\n', mode: '644' } });
        const r = await fileHandler.create(ctx).status([ITEM]);
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].code).toBe('BAD_PERM');
    });

    test('内容与绑定凭据不一致 → 明确报"凭据换过但没重新注入"', async () => {
        const { ctx } = fakeCtx({ '/root/.ops-experience/token': { content: 'OLD\n', mode: '600' } });
        const r = await fileHandler.create(ctx).status([ITEM]);
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].code).toBe('CONTENT_MISMATCH');
        expect(r.entries[0].message).toContain('不一致');
    });

    test('是目录 → 不能算注入', async () => {
        const { ctx } = fakeCtx({ '/root/.ops-experience/token': { kind: 'dir', content: '' } });
        const r = await fileHandler.create(ctx).status([ITEM]);
        expect(r.entries[0].code).toBe('PATH_NOT_REGULAR');
    });

    test('危险路径在 status 里也报出来（模板存了坏路径）', async () => {
        const { ctx } = fakeCtx();
        const r = await fileHandler.create(ctx).status([{ ...ITEM, path: '/proc/x' }]);
        expect(r.entries[0].code).toBe('PATH_PSEUDO_FS');
    });

    test('status 不发写命令', async () => {
        const { ctx, writeRemote } = fakeCtx();
        await fileHandler.create(ctx).status([ITEM]);
        expect(writeRemote).not.toHaveBeenCalled();
    });
});

describe('file.revoke', () => {
    test('删除对应文件', async () => {
        const { ctx, files } = fakeCtx({ '/root/.ops-experience/token': { content: 'S3CR3T\n', mode: '600' } });
        const r = await fileHandler.create(ctx).revoke([ITEM]);
        expect(r.changed).toBe(true);
        expect(files.has('/root/.ops-experience/token')).toBe(false);
    });

    test('文件不存在时如实说没东西可删', async () => {
        const { ctx } = fakeCtx();
        const r = await fileHandler.create(ctx).revoke([ITEM]);
        expect(r.changed).toBe(false);
    });
});
