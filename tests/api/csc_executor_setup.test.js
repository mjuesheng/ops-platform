'use strict';

/**
 * csc_executor_setup 的单元测试。
 *
 * 重点守两件事：
 *  1. 登录 URL 的提取只认 csc 的提示行，不能误抓日志里其它链接；
 *  2. 整个安装流程是幂等的 —— 每一步先探测，已满足就跳过。
 * 用假的 execCommand 模拟远端，不真的连机器。
 */

const setup = require('../../Service/dfx_platform/csc_executor_setup');

describe('csc_executor_setup · 登录 URL 提取', () => {
    test('抓 visit: 提示行下一行的链接', () => {
        const out = [
            'Starting csc cloud...',
            "Opening browser to sign in...",
            "If the browser didn't open, visit:",
            'https://example.internal/device/abc123?code=XYZ',
            'Waiting for authentication...',
        ].join('\n');
        expect(setup.extractLoginUrl(out))
            .toBe('https://example.internal/device/abc123?code=XYZ');
    });

    test('链接与提示在同一行时也能抓', () => {
        const out = "If the browser didn't open, visit: https://example.internal/d/1";
        expect(setup.extractLoginUrl(out)).toBe('https://example.internal/d/1');
    });

    test('没有登录提示时不乱抓 URL', () => {
        // 曾经这里会退化成"首个 URL"，把 Login successful 之后的
        // dashboard 入口当成待登录链接展示给用户，点了没用。
        expect(setup.extractLoginUrl('see https://x.test/a')).toBe('');
    });

    test('没有链接时返回空串', () => {
        expect(setup.extractLoginUrl('Waiting for authentication...')).toBe('');
        expect(setup.extractLoginUrl('')).toBe('');
        expect(setup.extractLoginUrl(null)).toBe('');
    });

    // 以下样本取自 198.51.100.130 上 csc 1.2.90 的真实输出。
    // 旧实现只认 `didn't open` / `visit:`，这一版两行都不匹配，
    // session 卡在 waiting_login、login_url 一直为空。
    test('csc 1.2.90 无头机器：Login URL 单独一行，提示是 open the URL above', () => {
        const out = [
            '[CoStrict] Opening browser for login...',
            '[CoStrict] Login URL: https://example.internal/oidc-auth/api/v1/plugin/login?machine_code=be76&state=5771&provider=casdoor',
            '[CoStrict] Could not open browser: exec: "xdg-open": executable file not found in $PATH',
            '[CoStrict] Please open the URL above manually.',
        ].join('\n');
        expect(setup.extractLoginUrl(out))
            .toBe('https://example.internal/oidc-auth/api/v1/plugin/login?machine_code=be76&state=5771&provider=casdoor');
    });

    test('URL 与提示行隔了好几行也能找到', () => {
        const out = [
            'https://example.internal/l?machine_code=zz',
            'some noise',
            'more noise',
            'Please open the URL above manually.',
        ].join('\n');
        expect(setup.extractLoginUrl(out))
            .toBe('https://example.internal/l?machine_code=zz');
    });

    test('ANSI 颜色码包着 URL 时仍能取到干净的链接', () => {
        const out = '\u001b[32m[CoStrict] Login URL:\u001b[0m \u001b[4mhttps://a.test/l?machine_code=zz\u001b[0m';
        expect(setup.extractLoginUrl(out)).toBe('https://a.test/l?machine_code=zz');
    });

    test('已登录时的使用入口不算登录链接（Login successful. Visit …）', () => {
        const out = 'Login successful. Visit https://example.internal/cloud for details';
        expect(setup.extractLoginUrl(out)).toBe('');
    });

    test('带 ANSI 颜色码的输出也能抓链接', () => {
        // csc 实际输出带 256 色转义，例如 "→ Checking for updates..."
        const esc = s => `\u001b[38;2;107;107;107m${s}\u001b[m`;
        const out = [
            esc("Opening browser to sign in..."),
            esc("If the browser didn't open, visit:"),
            esc('https://example.internal/device/real?code=1'),
        ].join('\n');
        expect(setup.extractLoginUrl(out)).toBe('https://example.internal/device/real?code=1');
    });

    test('已登录成功时不会把 dashboard 链接当成登录链接', () => {
        // 实际输出：Login successful. Visit https://example.internal/cloud
        const out = 'Login successful. Visit https://example.internal/cloud to use cloud services.';
        expect(setup.extractLoginUrl(out)).toBe('');
    });

    test('已登录成功的输出里不应把其它地址当成登录链接', () => {
        // 登录成功后 csc 会打印一串状态，其中可能带 profile/dashboard 地址。
        // 这些都不是"去这里登录"，不能展示成待登录链接。
        const out = 'Login successful.\nProfile: https://example.internal/profile';
        expect(setup.extractLoginUrl(out)).toBe('');
    });
});

describe('csc_executor_setup · 幂等与失败处理', () => {
    // sh() 会用 base64 传输脚本（避免多行被压成一行），
    // 所以这里先解码再判断，测试才看得到真实命令。
    const decode = (cmd) => {
        const m = String(cmd).match(/echo (\S+) \| base64 -d/);
        return m ? Buffer.from(m[1], 'base64').toString('utf8') : String(cmd);
    };
    const fakeExec = (script) => async (host, user, pwd, cmd) => script(decode(cmd), cmd);

    test('全部已满足 → 所有可跳过步骤都是 skipped', async () => {
        // probe 一律成功（返回 0）；alwaysRun 的升级步骤仍然执行
        const exec = fakeExec(cmd => {
            if (/CS_CLOUD_BIN" upgrade|cs-cloud.*upgrade/.test(cmd)) return { code: 0, output: 'upgraded' };
            return { code: 0, output: 'ok' };
        });
        const s = await setup.startInstall({
            host: '198.51.100.12', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 300));
        const snap = setup.snapshot(s);
        const byId = Object.fromEntries(snap.steps.map(x => [x.id, x]));
        expect(byId.install_bridge.state).toBe('skipped');
        expect(byId.bridge_setup.state).toBe('skipped');
        expect(byId.agent_codex.state).toBe('skipped');
        expect(byId.codex_binary.state).toBe('skipped');
        // 升级步骤强制运行
        expect(byId.bridge_upgrade.state).toBe('ok');
    });

    test('某步失败 → 立即中止并记录原因', async () => {
        const exec = fakeExec(cmd => {
            // 让升级步骤之前的探测都通过，专测升级失败时中止
            if (/CS_CLOUD_BIN" upgrade|cs-cloud.*upgrade/.test(cmd)) return { code: 1, output: 'registry unreachable' };
            return { code: 0, output: 'ok' };
        });
        const s = await setup.startInstall({
            host: '198.51.100.145', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 300));
        const snap = setup.snapshot(s);
        expect(snap.done).toBe(true);
        expect(snap.error).toContain('升级 cs-bridge');
        expect(snap.steps.find(x => x.id === 'bridge_upgrade').state).toBe('failed');
        // 失败的步骤之后的步骤不应被执行
        expect(snap.steps.find(x => x.id === 'agent_codex').state).toBe('pending');
    });

    test('同一 host 重复启动返回同一会话，避免并行安装打架', async () => {
        const exec = fakeExec(() => new Promise(() => {})); // 永不返回，模拟进行中
        const a = await setup.startInstall({ host: '198.51.100.167', password: '<REDACTED>', execCommand: exec });
        const b = await setup.startInstall({ host: '198.51.100.167', password: '<REDACTED>', execCommand: exec });
        expect(b.id).toBe(a.id);
    });

    test('snapshot 不含密码', async () => {
        const exec = fakeExec(() => new Promise(() => {}));
        const s = await setup.startInstall({
            host: '198.51.100.168', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        const json = JSON.stringify(setup.snapshot(s));
        expect(json).not.toContain('SECRET_PW');
    });

    test('snapshot 带出登录日志原文与已剥 ANSI', async () => {
        // 识别不到链接时，前端把原文摆出来让人自己找链接。
        // 已验证过的实测形态：URL 与提示行措辞各异，正则不可能穷举。
        const s = {
            id: 'x', host: 'h', done: false, error: '',
            loginUrl: '', loginState: 'pending',
            loginLog: '\u001b[32m[CoStrict] Login URL: https://a.test/l?machine_code=zz\u001b[0m',
            steps: [],
        };
        const snap = setup.snapshot(s);
        expect(snap.login_log).toContain('https://a.test/l');
        expect(snap.login_log).not.toContain('\u001b[');
    });

    test('登录完成后不再回传日志（避免页面留一堆过期输出）', () => {
        const s = {
            id: 'x', host: 'h', done: true, error: '',
            loginUrl: 'https://a.test/l', loginState: 'ok',
            loginLog: 'old output', steps: [],
        };
        expect(setup.snapshot(s).login_log).toBe('');
    });
});

describe('csc_executor_setup · 详情展示', () => {
    test('步骤详情不含 ANSI 转义码', async () => {
        // 实机验证时发现 detail 里漏出 \x1b[38;2;107;107;107m，
        // 页面会显示成乱码。tailLine 必须先剥离。
        const exec = async (h, u, p, cmd) => {
            const dec = Buffer.from((String(cmd).match(/echo (\S+) \| base64 -d/) || [])[1] || '', 'base64').toString();
            if (/CS_CLOUD_BIN" upgrade|cs-cloud.*upgrade/.test(dec)) {
                return { code: 0, output: '\u001b[38;2;107;107;107m  →\u001b[m \u001b[38;2;107;107;107mChecking for updates...\u001b[m' };
            }
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.162', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 300));
        const up = setup.snapshot(s).steps.find(x => x.id === 'bridge_upgrade');
        expect(up.detail).not.toMatch(/\u001b|\[\d+;\d+;\d+m/);
        expect(up.detail).toContain('Checking for updates');
    });
});

describe('csc_executor_setup · 退出码不能被管道掩盖', () => {
    test('PROFILE 开启 pipefail', () => {
        // `cmd | tail -20` 不开 pipefail 时退出码取自 tail，永远 0，
        // 于是 "codex: No such file" 之后仍显示 ✅。
        const src = require('fs').readFileSync(
            require('path').join(__dirname, '../../Service/dfx_platform/csc_executor_setup.js'), 'utf8');
        expect(src).toContain('set -o pipefail');
    });

    test('PROFILE 不再自己拼 PATH，交给 ssh.execCommand 统一补', () => {
        // PATH 只在一个地方维护（ssh.remotePathPrefix）。这里如果又写一份
        // export PATH，安装和体检就会再次分叉——198.51.100.130 正是这么坏的。
        expect(setup.PROFILE).not.toContain('export PATH');
        expect(setup.PROFILE).toContain('set -o pipefail');
        expect(setup.PROFILE).toContain('.bashrc');
    });

    test('命令失败时步骤必须判失败，即使失败信息在管道里', async () => {
        const exec = async (h, u, p, cmd) => {
            const dec = Buffer.from((String(cmd).match(/echo (\S+) \| base64 -d/) || [])[1] || '', 'base64').toString();
            // 模拟真实情况：命令报 "No such file"，但退出码非 0
            if (/codex --version/.test(dec)) {
                return { code: 127, output: 'bash: line 2: /usr/local/bin/codex: No such file or directory' };
            }
            if (/CS_CLOUD_BIN" upgrade|cs-cloud.*upgrade/.test(dec)) return { code: 0, output: 'ok' };
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.169', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 400));
        const snap = setup.snapshot(s);
        // codex_path 之前的步骤会因 probe 通过而跳过，codex_path 的 run 失败
        const cp = snap.steps.find(x => x.id === 'codex_path');
        expect(cp.state).toBe('failed');
        expect(snap.done).toBe(true);
    });

    test('codex_binary 末行不吞错误（无 || true）', () => {
        const src = require('fs').readFileSync(
            require('path').join(__dirname, '../../Service/dfx_platform/csc_executor_setup.js'), 'utf8');
        const seg = src.slice(src.indexOf("id: 'codex_binary'"), src.indexOf("id: 'codex_path'"));
        // 验证行本身不能带 || true（probe 行允许）
        const verifyLine = seg.split('\n').find(l => l.includes('--version'));
        expect(verifyLine).toBeTruthy();
        expect(verifyLine).not.toContain('|| true');
    });
});

describe('csc_executor_setup · 连接失败与重试', () => {
    test('连接被重置会重试，第二次成功则步骤通过', async () => {
        // 真机现象：csc cloud restart 后紧接的 SSH 报
        // kex_exchange_identification: Connection reset by peer。
        // 这类抖动重试一次就好，不该直接判失败。
        let upgradeCalls = 0;
        const exec = async (h, u, p, cmd) => {
            const dec = Buffer.from((String(cmd).match(/echo (\S+) \| base64 -d/) || [])[1] || '', 'base64').toString();
            if (/CS_CLOUD_BIN" upgrade|cs-cloud.*upgrade/.test(dec)) {
                upgradeCalls++;
                // 该步骤第一次连接被重置，第二次成功
                if (upgradeCalls === 1) {
                    return { code: 255, output: '', error: 'kex_exchange_identification: read: Connection reset by peer' };
                }
                return { code: 0, output: 'upgraded' };
            }
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.170', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 5000));
        const snap = setup.snapshot(s);
        // 同一步骤必须被调用两次：说明真的重试了
        expect(upgradeCalls).toBe(2);
        expect(snap.steps.find(x => x.id === 'bridge_upgrade').state).toBe('ok');
    });

    test('连接一直失败时，错误措辞指向网络而不是模型配置', async () => {
        const exec = async () => ({
            code: 255, output: '', error: 'kex_exchange_identification: read: Connection reset by peer',
        });
        const s = await setup.startInstall({
            host: '198.51.100.171', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        // 首个探测失败 → 重试 3 次（1.5s+3s 退避）后判失败，留足时间
        await new Promise(r => setTimeout(r, 20000));
        const snap = setup.snapshot(s);
        expect(snap.done).toBe(true);
        expect(snap.error).toContain('无法连接执行机');
        // 不能把网络问题写成"切换默认模型失败"
        expect(snap.error).not.toContain('切换默认模型失败');
    }, 40000);

    test('命令本身失败不重试，直接报命令输出', async () => {
        let n = 0;
        const exec = async (h, u, p, cmd) => {
            const dec = Buffer.from((String(cmd).match(/echo (\S+) \| base64 -d/) || [])[1] || '', 'base64').toString();
            if (/CS_CLOUD_BIN" upgrade|cs-cloud.*upgrade/.test(dec)) { n++; return { code: 3, output: 'registry unreachable' }; }
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.172', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 500));
        const snap = setup.snapshot(s);
        // 命令层失败只执行一次，不重试
        expect(n).toBe(1);
        expect(snap.error).toContain('registry unreachable');
    });
});

describe('csc_executor_setup · codex 定位', () => {
    test('codex_path 会从 PATH 里找，不只看 ~/.costrict/bin', () => {
        // 真机：codex 在 /config/.local/nodejs/bin/codex（已在 PATH 中），
        // 但 ~/.costrict/bin 是空的。只认写死路径会误报「未找到 codex」。
        const src = require('fs').readFileSync(
            require('path').join(__dirname, '../../Service/dfx_platform/csc_executor_setup.js'), 'utf8');
        const seg = src.slice(src.indexOf("id: 'codex_path'"), src.indexOf("id: 'codex_path'") + 1600);
        expect(seg).toContain('command -v codex');
    });

    test('set -e 下不用 `[ 条件 ] && cmd` 形式', () => {
        // `[ 假 ] && cmd` 在 set -e 下会以非 0 退出导致整步失败，
        // codex_path 里改成 if 写法。
        const src = require('fs').readFileSync(
            require('path').join(__dirname, '../../Service/dfx_platform/csc_executor_setup.js'), 'utf8');
        const start = src.indexOf("id: 'codex_path'");
        const seg = src.slice(start, start + 1600);
        expect(seg).not.toMatch(/^\s*'\[ -z "\$SRC" \] &&/m);
    });
});

describe('csc_executor_setup · codex 免审批配置', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const { spawnSync } = require('child_process');

    function bashPath() {
        if (process.platform !== 'win32') return 'bash';
        const candidates = [
            'C:\\Program Files\\Git\\bin\\bash.exe',
            'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
        ];
        return candidates.find(p => require('fs').existsSync(p)) || 'bash';
    }

    function toBashHome(home) {
        if (process.platform !== 'win32') return home;
        return home.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
    }

    function runCmd(home, script) {
        const r = spawnSync(bashPath(), ['-c', script], {
            encoding: 'utf8', env: { ...process.env, HOME: toBashHome(home) },
        });
        return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
    }

    const cfg = home => path.join(home, '.codex', 'config.toml');

    test('空配置：写入两个根节键，再跑一次保持不变', () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codexperm-'));
        const check = setup.codexPermissionsCmd('--check');
        const apply = setup.codexPermissionsCmd('--apply');
        expect(runCmd(home, check).code).toBe(1);
        expect(runCmd(home, apply).code).toBe(0);
        const txt = fs.readFileSync(cfg(home), 'utf8');
        expect(txt).toContain('sandbox_mode = "danger-full-access"');
        expect(txt).toContain('approval_policy = "never"');
        expect(runCmd(home, check).code).toBe(0);
        const again = runCmd(home, apply);
        expect(again.code).toBe(0);
        expect(again.out).toContain('codex_permissions=unchanged');
        expect(fs.readFileSync(cfg(home), 'utf8')).toBe(txt);
    });

    test('不依赖 python（重装时执行机可能没有 python3）', () => {
        const check = setup.codexPermissionsCmd('--check');
        const apply = setup.codexPermissionsCmd('--apply');
        expect(check).not.toContain('python');
        expect(apply).not.toContain('python');
        expect(check).toContain('awk');
        expect(apply).toContain('awk');
    });

    test('保留原有内容，只替换根节的错误取值', () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codexperm-'));
        fs.mkdirSync(path.dirname(cfg(home)), { recursive: true });
        fs.writeFileSync(cfg(home), [
            '# 手工配置',
            'model = "GLM-5.2"',
            'sandbox_mode = "workspace-write"  # 旧值',
            '',
            '[model_providers.costrict]',
            'approval_policy = "on-request"',
            '',
        ].join('\n'));
        expect(runCmd(home, setup.codexPermissionsCmd('--apply')).code).toBe(0);
        const txt = fs.readFileSync(cfg(home), 'utf8');
        expect(txt).toContain('# 手工配置');
        expect(txt).toContain('model = "GLM-5.2"');
        expect(txt).toContain('sandbox_mode = "danger-full-access"');
        expect(txt).toContain('approval_policy = "never"');
        // 节内的同名键不是 codex 的根级配置，不能被当成已配置
        expect(txt).toContain('[model_providers.costrict]\napproval_policy = "on-request"');
        // 改前备份
        const baks = fs.readdirSync(path.dirname(cfg(home))).filter(f => f.startsWith('config.toml.bak.'));
        expect(baks.length).toBe(1);
    });

    test('安装步骤里有独立的 codex_permissions，且 gateway connect 后重新确认', () => {
        const step = setup.STEPS.find(s => s.id === 'codex_permissions');
        expect(step).toBeTruthy();
        expect(step.title).toContain('免审批');
        expect(step.optional).toBe(true);
        expect(step.probe).toContain('awk');
        expect(step.run).toContain('awk');
        const src = fs.readFileSync(
            path.join(__dirname, '../../Service/dfx_platform/csc_executor_setup.js'), 'utf8');
        const idx = src.indexOf('await configureProxy(s, password, execCommand);');
        const tail = src.slice(idx, idx + 1200);
        expect(tail).toContain("codexPermissionsCmd('--apply')");
        // shenma 会覆盖 config.toml，这一步只兜底：复核失败要告警而不是中止安装
        expect(tail).toContain('不阻塞');
        expect(tail).not.toContain("s.error = `配置 codex 免审批失败");
    });
});

describe('csc_executor_setup · 模型清单', () => {
    test('目录缺失时返回 ok=false 而不是抛错', async () => {
        const exec = async () => ({ code: 0, output: '__NO_CATALOG__' });
        const r = await setup.listModels({ host: '198.51.100.173', password: '<REDACTED>', execCommand: exec });
        expect(r.ok).toBe(false);
        expect(r.models).toEqual([]);
    });

    test('解析出模型 slug 列表与当前值', async () => {
        const exec = async (h, u, p, cmd) => {
            const dec = Buffer.from((String(cmd).match(/echo (\S+) \| base64 -d/) || [])[1] || '', 'base64').toString();
            if (/csc_models\.py/.test(dec)) {
                return { code: 0, output: 'Qwen3.6-VL\nGLM-5.2\nDeepSeek-V4.1-Flash-Reasoning' };
            }
            return { code: 0, output: 'GLM-5.2' };
        };
        const r = await setup.listModels({ host: '198.51.100.174', password: '<REDACTED>', execCommand: exec });
        expect(r.ok).toBe(true);
        expect(r.models).toEqual(['Qwen3.6-VL', 'GLM-5.2', 'DeepSeek-V4.1-Flash-Reasoning']);
        expect(r.current).toBe('GLM-5.2');
    });

    test('默认模型常量与需求一致', () => {
        expect(setup.DEFAULT_MODEL).toBe('DeepSeek-V4.1-Flash-Reasoning');
    });

    test('当前模型解析：行尾注释/单引号/裸值/节内 model', async () => {
        // 这些写法都会让读出的串不在候选清单里 → 下拉框不标"（当前）"，
        // 用户看到的就是"当前模型识别不准"。
        // 远端执行的就是 READ_MODEL_PY，这里跑同一份源码，不存在实现漂移。
        const { execFileSync } = require('child_process');
        const fs = require('fs');
        const os = require('os');
        const path = require('path');
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curpy-'));
        const scriptPath = path.join(dir, 'cur.py');
        fs.writeFileSync(scriptPath, setup.READ_MODEL_PY);
        const pythonCmd = ['python3', 'python'].find(cmd => {
            try { execFileSync(cmd, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; }
        }) || 'python3';

        const run = (content) => {
            const f = path.join(dir, 'config.toml');
            fs.writeFileSync(f, content);
            try { return execFileSync(pythonCmd, [scriptPath, f], { encoding: 'utf8' }).trim(); }
            catch (e) { return 'ERR:' + e.message; }
        };

        expect(run('model_catalog_json = "/x.json"\nmodel = "Qwen3.6-VL"\nmodel_provider = "costrict"\n'))
            .toBe('Qwen3.6-VL');
        expect(run('model = "GLM-5.2"   # 我的默认模型\n')).toBe('GLM-5.2');
        expect(run("model = 'GLM-5.2'\n")).toBe('GLM-5.2');
        expect(run('model = GLM-5.2\n')).toBe('GLM-5.2');
        expect(run('model = DeepSeek-V4.1-Flash-Reasoning  # note\n')).toBe('DeepSeek-V4.1-Flash-Reasoning');
        // 引号里的 # 是值的一部分，不能被当注释切掉
        expect(run('model = "DeepSeek#V4"\n')).toBe('DeepSeek#V4');
        // 节内的 model 不是默认模型
        expect(run('[model_providers.costrict]\nmodel = "WRONG"\n')).toBe('');
        expect(run('model_provider = "costrict"\n')).toBe('');
    });

    test('安装阶段不接受 model 参数：选择只在最后一步做', async () => {
        // 模型清单要等 csc cloud 起来才下发，安装阶段无从选择。
        // startInstall 的签名里已没有 model，传了也不会生效。
        const src = require('fs').readFileSync(
            require('path').join(__dirname, '../../Service/dfx_platform/csc_executor_setup.js'), 'utf8');
        const sig = src.slice(src.indexOf('async function startInstall'), src.indexOf(') {', src.indexOf('async function startInstall')));
        expect(sig).not.toContain('model');
    });
});

describe('csc_executor_setup · 最后一步选模型', () => {
    const decode = (cmd) => {
        const m = String(cmd).match(/echo (\S+) \| base64 -d/);
        return m ? Buffer.from(m[1], 'base64').toString('utf8') : String(cmd);
    };

    /** 造一个装完 csc、能读到模型清单的假机器。 */
    function fakeHost(models, current) {
        return async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/csc_models\.py/.test(dec)) return { code: 0, output: models.join('\n') };
            if (/csc_cur\.py/.test(dec)) return { code: 0, output: current };
            if (/gateway connect|switch setup/.test(dec)) return { code: 0, output: 'proxy ok' };
            // restart 日志：已登录机器会输出就绪标志（Tunnel connected）
            if (new RegExp('csc-cloud-restart').test(dec)) {
                return { code: 0, output: '✓ started\\nTunnel connected' };
            }
            // 写 model 现在走 python 脚本
            if (/csc_setmodel\.py/.test(dec)) {
                return { code: 0, output: `model_before=${current}\nmodel_after=GLM-5.2` };
            }
            return { code: 0, output: 'ok' };
        };
    }

    test('模型命令走 gateway connect 且必须带 --model', async () => {
        // switch setup 已废弃（switch 只是 gateway 的兼容别名）；同时必须带
        // --model，否则 csc 会向云端拉一次清单，限流即失败（实测 429）。
        let gatewayCmd = '';
        const base = fakeHost(['Qwen3.6-VL', 'GLM-5.2'], 'Qwen3.6-VL');
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/gateway connect/.test(dec)) gatewayCmd = dec;
            return base(h, u, p, cmd);
        };
        const s = await setup.startInstall({
            host: '198.51.100.175', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1, loginTimeoutMs: 500,
        });
        await new Promise(r => setTimeout(r, 1500));
        expect(gatewayCmd).toContain('gateway connect');
        expect(gatewayCmd).toContain('--model');
        expect(gatewayCmd).toContain('Qwen3.6-VL');
    });

    test('读不到当前 model 时仍能继续（用默认模型兜底）', async () => {
        let gatewayCmd = '';
        const base = fakeHost(['Qwen3.6-VL'], '');
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/gateway connect/.test(dec)) gatewayCmd = dec;
            return base(h, u, p, cmd);
        };
        await setup.startInstall({
            host: '198.51.100.176', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1, loginTimeoutMs: 500,
        });
        await new Promise(r => setTimeout(r, 1500));
        // 用默认模型常量兜底，而不是让 csc 空手去问云端（那会 429）
        expect(gatewayCmd).toContain('--model');
        expect(gatewayCmd).toContain(setup.DEFAULT_MODEL);
    });

    test('gateway connect 失败时退回 switch setup（老版 cs-cloud）', async () => {
        const calls = [];
        const base = fakeHost(['Qwen3.6-VL'], 'Qwen3.6-VL');
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/gateway connect/.test(dec)) {
                calls.push('gateway');
                return { code: 1, output: '', error: 'unknown command' };
            }
            if (/switch setup/.test(dec)) {
                calls.push('switch');
                return { code: 0, output: 'proxy ok' };
            }
            return base(h, u, p, cmd);
        };
        await setup.startInstall({
            host: '198.51.100.177', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1, loginTimeoutMs: 500,
        });
        await new Promise(r => setTimeout(r, 1500));
        expect(calls).toEqual(['gateway', 'switch']);
    });

    test('安装跑到 waiting_model 停下，并带出模型清单', async () => {
        const exec = fakeHost(['Qwen3.6-VL', 'GLM-5.2'], 'Qwen3.6-VL');
        const s = await setup.startInstall({
            host: '198.51.100.178', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 1500));
        const snap = setup.snapshot(s);
        const cfg = snap.steps.find(x => x.id === 'model_switch');
        expect(cfg.state).toBe('waiting_model');
        // 注意：waiting_model 时整体还没 done，等用户选
        expect(snap.done).toBe(false);
        expect(snap.models).toEqual(['Qwen3.6-VL', 'GLM-5.2']);
        expect(snap.current_model).toBe('Qwen3.6-VL');
    });

    test('applyModel 写入所选模型并结束会话', async () => {
        const exec = fakeHost(['Qwen3.6-VL', 'GLM-5.2'], 'Qwen3.6-VL');
        const s = await setup.startInstall({
            host: '198.51.100.175', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 1500));
        const r = await setup.applyModel({
            sessionId: s.id, model: 'GLM-5.2', password: '<REDACTED>', execCommand: exec,
        });
        expect(r.ok).toBe(true);
        const snap = setup.snapshot(s);
        expect(snap.done).toBe(true);
        expect(snap.steps.find(x => x.id === 'model_switch').state).toBe('ok');
        expect(snap.steps.find(x => x.id === 'model_switch').detail).toContain('GLM-5.2');
    });

    test('不在清单里的模型被拒绝，不会瞎写', async () => {
        const exec = fakeHost(['Qwen3.6-VL', 'GLM-5.2'], 'Qwen3.6-VL');
        const s = await setup.startInstall({
            host: '198.51.100.176', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 1500));
        const r = await setup.applyModel({
            sessionId: s.id, model: 'NOT-A-MODEL', password: '<REDACTED>', execCommand: exec,
        });
        expect(r.ok).toBe(false);
        expect(r.error).toContain('不在该机器的可用模型清单里');
    });

    test('读不到清单时不改 model，流程正常结束', async () => {
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/csc_models\.py/.test(dec)) return { code: 0, output: '__NO_CATALOG__' };
            if (/csc-cloud-restart/.test(dec)) {
                return { code: 0, output: '✓ started\\nTunnel connected' };
            }
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.179', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 1500));
        const snap = setup.snapshot(s);
        const cfg = snap.steps.find(x => x.id === 'model_switch');
        expect(cfg.state).toBe('skipped');
        expect(cfg.detail).toContain('未改动 model');
        expect(snap.done).toBe(true);
    });
});

describe('csc_executor_setup · 写模型脚本', () => {
    test('用 python 写 config.toml，不依赖 sed 引号转义', () => {
        // 曾报：bash: line 16: unexpected EOF while looking for matching `"'
        // 因为 sed 表达式要穿过 JS→base64→bash 三层转义。
        const src = require('fs').readFileSync(
            require('path').join(__dirname, '../../Service/dfx_platform/csc_executor_setup.js'), 'utf8');
        const seg = src.slice(src.indexOf('async function writeModel'), src.indexOf('async function writeModel') + 3000);
        expect(seg).toContain('csc_setmodel.py');
        expect(seg).not.toContain('sed -i');
    });
});

describe('csc_executor_setup · 重启失败的人工指引', () => {
    const decode = (cmd) => {
        const m = String(cmd).match(/echo (\S+) \| base64 -d/);
        return m ? Buffer.from(m[1], 'base64').toString('utf8') : String(cmd);
    };

    test('restart 起不来 → 提示手动执行 cs-bridge restart', async () => {
        // 首次初始化要弹浏览器登录，后台 SSH 做不到。这类失败必须转人工，
        // 并且明确告诉用户"执行什么、之后怎么回来继续"。
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/csc-cloud-restart/.test(dec)) {
                // 后台任务启动失败
                return { code: 1, output: '', error: 'csc: command not found' };
            }
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.180', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 2000));
        const snap = setup.snapshot(s);
        const rs = snap.steps.find(x => x.id === 'cloud_restart');
        expect(rs.state).toBe('failed');
        expect(snap.manual_action).toBe('cs-bridge restart');
        expect(snap.error).toContain('cs-bridge restart');
        expect(snap.error).toContain('重新点击安装');
    });

    test('等不到登录/就绪 → 同样给手动指引', async () => {
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/csc-cloud-restart/.test(dec)) {
                return { code: 0, output: 'waiting...' }; // 既无就绪也无登录标志
            }
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.181', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 2,
        });
        await new Promise(r => setTimeout(r, 3000));
        const snap = setup.snapshot(s);
        expect(snap.steps.find(x => x.id === 'cloud_restart').state).toBe('failed');
        expect(snap.manual_action).toBe('cs-bridge restart');
    });

    test('cs-bridge 自己打印 login timeout 后立刻判失败，不空等（198.51.100.130 实际现象）', async () => {
        // 实测：浏览器登录成功、票据留在服务端，但等待进程 600s 后退出。
        // 平台只认成功标志 → 一直"等待登录"，用户看到的是"登录完了也没反应"。
        // 关键区分点：**轮询被提前打断**。
        // 两条失败路径（识别到 csc 的 login timeout / 平台轮询次数耗尽）
        // 最终文案一样，只看文案抓不到本改动（实测删掉关键词后全绿）。
        // 因此统计日志读取次数：识别到超时只需 1 次就该结束，
        // 没识别则会一直读到 loginAttempts 用完。
        let logReads = 0;
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/cat\s+\S*csc-cloud-restart\.log/.test(dec)) {
                logReads++;
                return {
                    code: 0,
                    output: '[CoStrict] Login URL: https://x/l?machine_code=abc\n'
                        + 'login timeout after 600 seconds',
                };
            }
            if (/CS_CLOUD_BIN" restart|cs-cloud.*restart/.test(dec)) return { code: 0, output: 'started' };
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.182', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 5,
        });
        await new Promise(r => setTimeout(r, 500));
        const snap = setup.snapshot(s);
        expect(snap.steps.find(x => x.id === 'cloud_restart').state).toBe('failed');
        expect(logReads).toBeLessThan(5);   // 提前结束，没读满 5 轮
        expect(snap.error).toContain('已记住登录态');
    });

    test('其它步骤失败不带手动指引（避免误导去重跑 restart）', async () => {
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/CS_CLOUD_BIN" upgrade|cs-cloud.*upgrade/.test(dec)) return { code: 1, output: 'registry err' };
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.182', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 1,
        });
        await new Promise(r => setTimeout(r, 1200));
        const snap = setup.snapshot(s);
        expect(snap.done).toBe(true);
        expect(snap.manual_action).toBe('');
    });

    test('重启成功后不带手动指引', async () => {
        const exec = async (h, u, p, cmd) => {
            const dec = decode(cmd);
            if (/csc-cloud-restart/.test(dec)) {
                return { code: 0, output: '✓ started\nTunnel connected' };
            }
            if (/csc_models\.py/.test(dec)) return { code: 0, output: 'Qwen3.6-VL' };
            return { code: 0, output: 'ok' };
        };
        const s = await setup.startInstall({
            host: '198.51.100.183', password: '<REDACTED>', execCommand: exec,
            loginIntervalMs: 10, loginAttempts: 2,
        });
        await new Promise(r => setTimeout(r, 2500));
        const snap = setup.snapshot(s);
        expect(snap.steps.find(x => x.id === 'cloud_restart').state).toBe('ok');
        expect(snap.manual_action).toBe('');
    });
});

describe('csc_executor_setup · codex 最新版本', () => {
    test('版本比较：只按数字段比，不认字符串大小', () => {
        expect(setup.isVersionOutdated('0.166.0', '0.167.2')).toBe(true);
        expect(setup.isVersionOutdated('0.167.2', '0.167.2')).toBe(false);
        // 0.170 > 0.167，不能被字符串比较误判成旧版本
        expect(setup.isVersionOutdated('0.170.0', '0.167.2')).toBe(false);
        expect(setup.isVersionOutdated('1.0.0', '0.167.2')).toBe(false);
        expect(setup.isVersionOutdated(null, '0.167.2')).toBe(null);
        expect(setup.isVersionOutdated('0.167.2', null)).toBe(null);
    });
});

describe('csc_executor_setup · 步骤定义', () => {
    test('步骤顺序符合需求文档', () => {
        // DNS 最先：后面每一步都要访问内网域名（shenma / mirrors / artifacts）。
        // 域名环境变量其次注入，install/upgrade/setup 才能从 profile.d 读到。
        expect(setup.STEPS.map(s => s.id)).toEqual([
            'dns_hosts',
            'base_url', 'install_bridge', 'bridge_upgrade', 'bridge_setup',
            'agent_codex', 'codex_binary', 'codex_path', 'codex_permissions',
        ]);
    });

    test('DNS 步骤排在最前，避免 curl 解析失败', () => {
        expect(setup.STEPS[0].id).toBe('dns_hosts');
        // 探测要覆盖三处安装期会用到的域名
        const probe = String(setup.STEPS[0].probe);
        for (const h of ['mirrors.sangfor.org', 'artifacts.sangfor.com', 'nexus.sangfor.com']) {
            expect(probe).toContain(h);
        }
        // 幂等靠 getent：能解析就跳过，不做无谓改写
        expect(probe).toContain('getent hosts');
        // 任一域名解析不了就判失败（触发 run）
        expect(probe).toContain('|| exit 1');
    });

    test('DNS 步骤写入 /etc/hosts 的两条映射，且不改 resolv.conf', () => {
        const run = String(setup.STEPS[0].run);
        // base64 传输：避开 JS→bash 的引号转义坑
        const m = run.match(/echo (\S+) \| base64 -d \| python3 -/);
        expect(m).toBeTruthy();
        const py = Buffer.from(m[1], 'base64').toString('utf8');

        // 两条确认过的映射
        expect(py).toContain('200.200.1.241');
        expect(py).toContain('mirrors.sangfor.org');
        expect(py).toContain('mirrors.sangfor.com');
        expect(py).toContain('docker.sangfor.com');
        expect(py).toContain('200.200.42.194');
        expect(py).toContain('artifacts.sangfor.com');
        expect(py).toContain('nexus.sangfor.com');

        // 写的是 hosts，不是 resolv.conf（后者只认 nameserver/search）
        expect(py).toContain('/etc/hosts');
        expect(py).not.toContain('resolv.conf');

        // 幂等与合并语义
        expect(py).toContain('def resolvable');
        expect(py).toContain('getent');
        // 已有该 IP 的行 → 追加到那一行，不新起重复行
        expect(py).toContain('lines[i] = ln.rstrip()');
        // 改之前备份
        expect(py).toContain('HOSTS + ".ops-backup"');
        // 不猜其它域名的 IP：ENTRIES 里不能出现 shenma（它继续走 DNS）
        const entriesStart = py.indexOf('ENTRIES = [');
        const entriesEnd = py.indexOf(']', entriesStart);
        const entriesBlock = py.slice(entriesStart, entriesEnd + 1);
        expect(entriesBlock).not.toContain('shenma.sangfor.com.cn');
    });

    test('DNS 步骤是必跑步骤，失败要中断安装（不能 || true 吞掉）', () => {
        const st = setup.STEPS[0];
        expect(st.optional).toBeFalsy();
        expect(String(st.run)).not.toContain('|| true');
        expect(st.timeoutMs).toBeGreaterThan(0);
    });

    test('只有升级步骤强制运行，其余都有可跳过的探测', () => {
        const forced = setup.STEPS.filter(s => s.alwaysRun).map(s => s.id);
        expect(forced).toEqual(['bridge_upgrade']);
        for (const s of setup.STEPS) {
            expect(typeof s.probe).toBe('string');
            expect(s.probe.length).toBeGreaterThan(0);
        }
    });

    test('codex 走 sfspm 制品库装最新版，禁止回退旧 zip', () => {
        const st = setup.STEPS.find(s => s.id === 'codex_binary');
        const run = String(st.run);
        expect(run).toContain("sfspm auth 'MjU3MTI3OTU0Nzrpg53kvJ81OTAzMg==' --url=http://artifacts.sangfor.com");
        expect(run).toContain('sf-codex-release codex-linux-x64 --target_path="$TMP/codex.tar.gz"');
        expect(run).toContain('tar xzf');
        // 旧静态 zip 回退必须彻底移除
        expect(run).not.toContain('sf-codex.zip');
        expect(run).not.toContain('unzip');
        // 探针比较版本，而不是只看命令是否存在
        expect(st.probe).toContain('$CUR');
        expect(st.probe).toContain('$LATEST');
        expect(st.probe).toContain('"$CUR" = "$LATEST"');
    });

    test('最新版本查制品库接口，不能触发整包下载', () => {
        const cmd = setup.LATEST_ARTIFACT_CMD;
        expect(cmd).toContain('/api/artifacts/package/by_remote_repository_name/sf-codex-release');
        expect(cmd).toContain('RepositoryToken: MjU3MTI3OTU0Nzrpg53kvJ81OTAzMg==');
        expect(cmd).toContain('latest_version');
        // sfspm download + /proc 的写法会把 225MB 下完才失败，禁止再用
        expect(cmd).not.toContain('sfspm download');
        expect(cmd).not.toContain('/proc');
    });

    test('重启与模型配置是独立步骤，不混在命令列表里', () => {
        expect(setup.RESTART_STEP.id).toBe('cloud_restart');
        expect(setup.CONFIG_STEP.id).toBe('model_switch');
        expect(setup.STEPS.map(s => s.id)).not.toContain('cloud_restart');
    });
});
