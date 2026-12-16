/**
 * fsguard：任意路径写 root 文件的闸门。
 *
 * 这层存在的唯一理由：`file` 类型允许模板声明任意绝对路径，平台以 root 身份
 * 写执行机。所以静态检查必须挡住伪文件系统 / 敏感系统文件 / 路径穿越，
 * 运行时检查必须挡住符号链接和目录。这里逐条钉住。
 */
const g = require('../../Service/dfx_platform/inject/fsguard');

describe('assertSafePath：静态检查', () => {
    test('正常绝对路径通过', () => {
        for (const p of ['/root/.ops-experience/token', '/opt/app/conf/key', '/tmp/x']) {
            expect(g.assertSafePath(p).ok).toBe(true);
        }
    });

    test('空路径被拒', () => {
        expect(g.assertSafePath('').code).toBe('PATH_REQUIRED');
        expect(g.assertSafePath(null).code).toBe('PATH_REQUIRED');
    });

    test('相对路径被拒（要求绝对路径）', () => {
        expect(g.assertSafePath('root/token').code).toBe('PATH_NOT_ABSOLUTE');
        expect(g.assertSafePath('./token').code).toBe('PATH_NOT_ABSOLUTE');
    });

    test('**路径穿越**：含 .. 一律拒绝', () => {
        expect(g.assertSafePath('/root/../etc/shadow').code).toBe('PATH_TRAVERSAL');
        expect(g.assertSafePath('/tmp/a/../../etc/passwd').code).toBe('PATH_TRAVERSAL');
    });

    test('含 . 段被拒（要求写规范形式）', () => {
        expect(g.assertSafePath('/root/./token').code).toBe('PATH_NOT_NORMALIZED');
    });

    test('**伪文件系统**全部拒绝', () => {
        for (const p of ['/proc/self/environ', '/sys/kernel/x', '/dev/null',
                         '/run/app.pid', '/proc', '/sys']) {
            expect(g.assertSafePath(p).code).toBe('PATH_PSEUDO_FS');
        }
        // 只是名字像的不算
        expect(g.assertSafePath('/procfs/x').ok).toBe(true);
        expect(g.assertSafePath('/tmp/proc/x').ok).toBe(true);
    });

    test('**敏感系统文件**全部拒绝', () => {
        for (const p of ['/etc/passwd', '/etc/shadow', '/etc/sudoers',
                         '/etc/sudoers.d/ops', '/etc/ssh/sshd_config',
                         '/etc/pam.d/sshd', '/etc/fstab', '/etc/crontab',
                         '/boot/grub/grub.cfg', '/etc/ld.so.preload',
                         '/etc/profile', '/etc/bash.bashrc', '/etc/environment',
                         '/etc/systemd/system/x.service']) {
            expect(g.assertSafePath(p).code).toBe('PATH_PROTECTED');
        }
    });

    test('系统变量专用的 profile.d 文件是唯一例外（平台自己托管）', () => {
        expect(g.assertSafePath('/etc/profile.d/dfx-ops-console-env.sh').ok).toBe(true);
        // 但别的 profile.d 文件仍不许写
        expect(g.assertSafePath('/etc/profile.d/other.sh').code).toBe('PATH_PROTECTED');
    });

    test('根目录本身被拒', () => {
        expect(g.assertSafePath('/').code).toBe('PATH_INVALID');
    });

    test('重复斜杠被规范化，不误判', () => {
        const r = g.assertSafePath('/root//.ops-experience///token');
        expect(r.ok).toBe(true);
        expect(r.path).toBe('/root/.ops-experience/token');
    });

    test('isSafePath 是 assertSafePath 的布尔封装', () => {
        expect(g.isSafePath('/root/a')).toBe(true);
        expect(g.isSafePath('/etc/shadow')).toBe(false);
    });
});

describe('assertWritable：运行时检查', () => {
    const mkRun = (out) => jest.fn().mockResolvedValue({ code: 0, output: out, error: '' });

    test('**符号链接**被拒（防跟随到别处）', async () => {
        const r = await g.assertWritable(mkRun('kind=symlink\nmode=777 size=10'), '/root/token');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('PATH_SYMLINK');
    });

    test('**目录**被拒', async () => {
        const r = await g.assertWritable(mkRun('kind=dir\nmode=755 size=4096'), '/root/token');
        expect(r.code).toBe('PATH_IS_DIR');
    });

    test('设备/管道等非普通文件被拒', async () => {
        const r = await g.assertWritable(mkRun('kind=other\nmode=666 size=0'), '/root/token');
        expect(r.code).toBe('PATH_NOT_REGULAR');
    });

    test('不存在 → 可写（之后会创建）', async () => {
        const r = await g.assertWritable(mkRun('kind=none'), '/root/new-token');
        expect(r.ok).toBe(true);
        expect(r.probe.kind).toBe('none');
    });

    test('普通文件 → 可写，并带回当前权限供上层判断"是不是我们写的"', async () => {
        const r = await g.assertWritable(mkRun('kind=file\nmode=600 size=12'), '/root/token');
        expect(r.ok).toBe(true);
        expect(r.probe.mode).toBe('600');
        expect(r.probe.size).toBe(12);
    });

    test('静态检查先跑：危险路径不会 SSH', async () => {
        const run = mkRun('kind=file');
        const r = await g.assertWritable(run, '/etc/shadow');
        expect(r.code).toBe('PATH_PROTECTED');
        expect(run).not.toHaveBeenCalled();
    });
});

describe('probePath 命令拼装', () => {
    test('一次命令拿到类型 + 权限 + 大小', async () => {
        const run = jest.fn().mockResolvedValue({ code: 0, output: 'kind=file\nmode=600 size=9', error: '' });
        const p = await g.probePath(run, '/root/t');
        expect(p).toMatchObject({ exists: true, kind: 'file', mode: '600', size: 9 });
        const cmd = run.mock.calls[0][0];
        expect(cmd).toContain('-L');
        expect(cmd).toContain('-d');
        expect(cmd).toContain('-f');
        expect(cmd).toContain('stat -c');
    });

    test('路径里有单引号也不会破坏命令（shell 引用）', async () => {
        const run = jest.fn().mockResolvedValue({ code: 0, output: 'kind=none', error: '' });
        await g.probePath(run, "/root/o'brien/token");
        expect(run.mock.calls[0][0]).toContain(`'/root/o'\\''brien/token'`);
    });
});

describe('ensureParentDir', () => {
    test('mkdir -p 父目录', async () => {
        const run = jest.fn().mockResolvedValue({ code: 0, output: 'rc=0', error: '' });
        const r = await g.ensureParentDir(run, '/root/.ops-experience/token');
        expect(r.ok).toBe(true);
        expect(r.dir).toBe('/root/.ops-experience');
        expect(run.mock.calls[0][0]).toContain('mkdir -p');
    });

    test('失败时报 MKDIR_FAILED 并带回原因', async () => {
        const run = jest.fn().mockResolvedValue({ code: 0, output: 'Permission denied\nrc=1', error: '' });
        const r = await g.ensureParentDir(run, '/root/x/token');
        expect(r.code).toBe('MKDIR_FAILED');
        expect(r.message).toContain('Permission denied');
    });
});

describe('shq：shell 单引号引用', () => {
    test('普通串加引号', () => {
        expect(g.shq('abc')).toBe(`'abc'`);
    });
    test('内嵌单引号被转义', () => {
        expect(g.shq("a'b")).toBe(`'a'\\''b'`);
    });
    test('null/undefined 变空串', () => {
        expect(g.shq(null)).toBe(`''`);
    });
});
