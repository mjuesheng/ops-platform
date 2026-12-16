'use strict';

/**
 * 写权限实测（`git push --dry-run`）。
 *
 * 需要它的原因：scope 以前是保存时的一个"可写"复选框，平台从不验证。
 * 实测发现 `git-common-shenma` 的 token 明明能 push，却因为当时没勾而
 * 记成只读，导致 `resolve?scope=write` 取不到它——token 好着，技能却报
 * NO_CREDENTIAL。权限是客观事实，必须测，不能填。
 *
 * 三种结论要严格分开：
 *   can_write=true   实测能写
 *   can_write=false  实测不能写（明确的权限拒绝）
 *   can_write=null   **判不了**（缺仓库/网络不通/认证失败）——不能当只读写回
 */
const probe = require('../../Service/dfx_platform/credential_write_probe');

const HOST = 'https://git.example.com';
const SECRET = '<REDACTED>';

describe('probeWrite', () => {
    /** 记录调用顺序的假 runGit，按 args[0] 分派结果。 */
    function fakeGit(overrides = {}) {
        const calls = [];
        const fn = jest.fn(async (args, opts) => {
            calls.push({ args, opts });
            const verb = args[0];
            if (verb === 'init' || verb === 'commit') return { code: 0, stdout: '', stderr: '' };
            if (verb === 'push') {
                return overrides.push || { code: 0, stdout: '', stderr: '' };
            }
            return { code: 0, stdout: '', stderr: '' };
        });
        fn.calls = calls;
        return fn;
    }

    test('push --dry-run 成功 → can_write=true', async () => {
        const runGit = fakeGit();
        const r = await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        expect(r.ok).toBe(true);
        expect(r.can_write).toBe(true);
        expect(r.message).toContain('实测可写');
    });

    test('必须用 --dry-run，绝不真的推', async () => {
        const runGit = fakeGit();
        await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        const pushCall = runGit.calls.find(c => c.args[0] === 'push');
        expect(pushCall).toBeTruthy();
        expect(pushCall.args).toContain('--dry-run');
    });

    test('先造空提交再推，否则 push 会因"无事可做"假成功', async () => {
        const runGit = fakeGit();
        await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        const verbs = runGit.calls.map(c => c.args[0]);
        expect(verbs.indexOf('commit')).toBeGreaterThan(-1);
        expect(verbs.indexOf('commit')).toBeLessThan(verbs.indexOf('push'));
        const commitCall = runGit.calls.find(c => c.args[0] === 'commit');
        expect(commitCall.args).toContain('--allow-empty');
        // 必须在探测用的临时目录里执行
        expect(commitCall.opts.cwd).toBeTruthy();
    });

    test('明确的权限拒绝 → can_write=false', async () => {
        const runGit = fakeGit({
            push: { code: 1, stdout: '', stderr: 'remote: You are not allowed to push code to this project.' },
        });
        const r = await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        expect(r.can_write).toBe(false);
        expect(r.code).toBe('FORBIDDEN');
    });

    test('分支保护也算不可写（但仍是明确结论）', async () => {
        const runGit = fakeGit({
            push: { code: 1, stdout: '', stderr: 'remote: GitLab: You are not allowed to push code to protected branches on this project.' },
        });
        const r = await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        expect(r.can_write).toBe(false);
    });

    test('网络不通 → can_write=null（判不了，不能当只读）', async () => {
        const runGit = fakeGit({
            push: { code: 128, stdout: '', stderr: 'fatal: unable to access ...: Connection timed out' },
        });
        const r = await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        expect(r.ok).toBe(false);
        expect(r.can_write).toBeNull();
        expect(r.code).toBe('NETWORK');
    });

    test('认证失败 → can_write=null（凭据问题不等于无写权限）', async () => {
        const runGit = fakeGit({
            push: { code: 128, stdout: '', stderr: 'fatal: Authentication failed for x' },
        });
        const r = await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        expect(r.can_write).toBeNull();
        expect(r.code).toBe('AUTH');
    });

    test('缺仓库路径 → 不去探测，直接说判不了', async () => {
        const runGit = fakeGit();
        const r = await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '', runGit });
        expect(r.can_write).toBeNull();
        expect(r.code).toBe('NO_REPO');
        expect(r.message).toContain('repo:');
        expect(runGit).not.toHaveBeenCalled();
    });

    test('只有主机根（repoPath=/）也算缺仓库', async () => {
        const runGit = fakeGit();
        const r = await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/', runGit });
        expect(r.code).toBe('NO_REPO');
        expect(runGit).not.toHaveBeenCalled();
    });

    test('secret 不进命令行参数，只走环境变量', async () => {
        const runGit = fakeGit();
        await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        for (const c of runGit.calls) {
            expect(JSON.stringify(c.args)).not.toContain(SECRET);
        }
        const pushCall = runGit.calls.find(c => c.args[0] === 'push');
        expect(pushCall.opts.env.GIT_ASKPASS_PASS).toBe(SECRET);
    });

    test('推送目标带上仓库路径', async () => {
        const runGit = fakeGit();
        await probe.probeWrite({ host: HOST, secret: SECRET, repoPath: '/g/repo', runGit });
        const pushCall = runGit.calls.find(c => c.args[0] === 'push');
        expect(pushCall.args).toContain(`${HOST}/g/repo`);
    });
});
