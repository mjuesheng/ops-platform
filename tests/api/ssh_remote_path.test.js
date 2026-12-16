'use strict';

/**
 * 远端 PATH 统一注入。
 *
 * 背景：远端用户级工具（csc / codex / cs-cloud / npm）装在 ~/.costrict/bin、
 * /config/.local/nodejs/bin 这类非标准目录，而 `ssh host <cmd>` 只有 sshd 的
 * 默认 PATH。以前每个模块各自拼前缀，同一台机器在不同功能里结论不同
 * （198.51.100.130：体检说没装 csc，安装却能装上）。现在只在 execCommand 里补一份。
 *
 * 这里守住四条不变式：
 *   1. 默认补 PATH，且原 PATH 留在末尾（只补齐、不覆盖）；
 *   2. path:'none' 原样下发（ssh_host 转发 / 纯连通性探测）；
 *   3. ssh_host 转发不能套前缀（前缀会落在容器侧，语义不对）；
 *   4. 用户级模块不再各自拼前缀。
 */
const fs = require('fs');
const path = require('path');
const ssh = require('../../Service/api_server/modules/ssh');

describe('远端 PATH · remotePathPrefix', () => {
    test('包含配置里的目录，且原 PATH 保留在末尾作为兜底', () => {
        const p = ssh.remotePathPrefix();
        expect(p).toContain('/config/.local/nodejs/bin');
        expect(p).toContain('/usr/local/nodejs/bin');
        expect(p).toContain('.costrict/bin');
        // 配置目录优先（~/.costrict/bin 里的 csc/codex 是新版），原 PATH 兜底
        expect(p).toMatch(/export PATH=.*:"\$PATH";$/);
        expect(p.indexOf('.costrict/bin')).toBeLessThan(p.indexOf('"$PATH"'));
    });

    test('source 了 nvm/asdf，让版本管理动态添加的目录也能进 PATH', () => {
        const p = ssh.remotePathPrefix();
        expect(p).toContain('.nvm/nvm.sh');
        expect(p).toContain('.asdf/asdf.sh');
    });

    test('login 模式额外加载 .bashrc（部分机器只把 PATH 写在这里）', () => {
        expect(ssh.remotePathPrefix('login')).toContain('.bashrc');
        expect(ssh.remotePathPrefix()).not.toContain('.bashrc');
    });

    test('~ 用 $HOME 展开，不绑死 /root', () => {
        expect(ssh.remotePathPrefix()).toContain('"$HOME"/".costrict/bin"');
        expect(ssh.remotePathPrefix()).not.toContain('/root/.costrict');
    });

    test('顺序即优先级：配置目录按序在前，原 PATH 垫底', () => {
        const p = ssh.remotePathPrefix();
        const order = ['/usr/local/nodejs/bin', '/config/.local/nodejs/bin', '"$PATH"']
            .map(s => p.indexOf(s));
        expect(order.every(i => i >= 0)).toBe(true);
        expect(order[0]).toBeLessThan(order[1]);
        expect(order[1]).toBeLessThan(order[2]);
    });

    test('目录不存在也无害：前缀只做拼接，不做存在性判断', () => {
        // 这些目录在异构机器上大多不存在，前缀必须照样拼出来——
        // PATH 里多几个无效项不影响查找，但要保证一次 SSH 就能覆盖所有机器。
        expect(ssh.remotePathPrefix()).toContain('/config/.local/nodejs/bin');
    });
});

describe('远端 PATH · withRemotePath', () => {
    test('默认给命令加前缀', () => {
        const out = ssh.withRemotePath('npm install -g @costrict/csc');
        expect(out).toContain('export PATH=');
        expect(out.endsWith('npm install -g @costrict/csc')).toBe(true);
    });

    test("path:'none' 原样返回，不注入", () => {
        const cmd = 'echo ok';
        expect(ssh.withRemotePath(cmd, { path: 'none' })).toBe(cmd);
    });

    test('前缀里不出现未展开的 ~（远端不会把它当家目录）', () => {
        expect(ssh.withRemotePath('id')).not.toMatch(/PATH=[^;]*~(?!\/)/);
    });
});

describe('远端 PATH · execCommand 真的用了它', () => {
    // 只断言 withRemotePath 的返回值不够：把 execCommand 里的调用删掉，
    // 那种测试照样全绿（已实测）。必须看真正传给 sshpass 的命令参数。
    //
    // ssh.js 是 `const { spawn } = require('child_process')` 解构导入的，
    // 事后 spy 官方导出无效——只能在重新 require 前替换模块。
    let captured;
    let exec;

    beforeEach(() => {
        captured = [];
        jest.resetModules();
        jest.doMock('child_process', () => ({
            spawn: (bin, args) => {
                captured.push(args);
                const proc = {
                    stdout: { on: (e, cb) => { if (e === 'data') setImmediate(() => cb(Buffer.from('ok'))); } },
                    stderr: { on: () => {} },
                    stdin: { end: () => {} },
                    on: (e, cb) => { if (e === 'close') setImmediate(() => cb(0)); },
                    kill: () => {},
                };
                return proc;
            },
        }));
        exec = require('../../Service/api_server/modules/ssh');
    });

    afterEach(() => jest.dontMock('child_process'));

    const lastArg = () => captured[0][captured[0].length - 1];

    test('默认下发的命令带 PATH 前缀', async () => {
        await exec.execCommand('198.51.100.161', 'root', 'pwd', 'npm install -g x');
        expect(lastArg()).toContain('export PATH=');
        expect(lastArg()).toContain('npm install -g x');
    });

    test("path:'none' 时命令原样下发", async () => {
        await exec.execCommand('198.51.100.161', 'root', 'pwd', 'echo ok', 22, 1000, { path: 'none' });
        expect(lastArg()).toBe('echo ok');
    });

    test('login 模式会加载 .bashrc', async () => {
        await exec.execCommand('198.51.100.161', 'root', 'pwd', 'id', 22, 1000, { path: 'login' });
        expect(lastArg()).toContain('.bashrc');
    });
});

describe('远端 PATH · 只在 execCommand 一处维护', () => {
    const read = p => fs.readFileSync(path.join(__dirname, '../../Service/dfx_platform', p), 'utf8');

    test('skill_sync 不再自己拼目录清单与 rc 脚本', () => {
        const src = read('skill_sync.js');
        // 函数保留（调用方按名引用），但实现必须委托给 ssh 层
        expect(src).toMatch(/function remotePathPrefix\(\)\s*\{\s*return ssh\.remotePathPrefix\(\);/);
        expect(src).not.toContain('remote_path_prepend ||');
    });

    test('csc_executor_setup 的 PROFILE 不含 export PATH', () => {
        const setup = require('../../Service/dfx_platform/csc_executor_setup');
        expect(setup.PROFILE).not.toContain('export PATH');
    });

    test('agent_baseline 不再自己包 bash -i', () => {
        const src = read('agent_baseline.js');
        expect(src).not.toContain('bash -i -c');
        // 交互式语义交给 execCommand：loginShell 映射成 path 模式
        expect(src).toMatch(/\?\s*'login'\s*:\s*'default'/);
    });

    test('ssh_host 转发显式跳过 PATH 前缀', () => {
        const src = fs.readFileSync(
            path.join(__dirname, '../../Service/api_server/modules/ssh.js'), 'utf8');
        const block = src.slice(src.indexOf('function execCommandOnHost'));
        expect(block).toContain("{ path: PATH_MODE_NONE }");
    });
});
