/**
 * csc_executor_setup.js — 执行机基础配置：一键安装 cs-bridge + codex
 *
 * csc 是 CoStrict CLI，cs-bridge（实体是 ~/.costrict/bin/cs-cloud）是桥接层，
 * 两者不是同一个组件。新版流程不再必须装 csc，安装/升级/配置都直接走 bridge。
 *
 * 背景：新执行机上手要敲十来条命令（装 cs-bridge、升级、注册命令、切 agent、
 * 下载解压 codex、配置模型代理、改 config.toml）。这些命令彼此有依赖，
 * 中间还有一步必须在浏览器里点登录链接，不适合让人照文档手敲。
 *
 * 设计要点（都踩过坑）：
 *  - 幂等：每一步先探测现状，已满足就跳过，重复执行不会把环境搞坏；
 *  - 非阻塞登录：`cs-bridge restart` 会打印一个登录 URL 然后等人点。
 *    后台没有浏览器，所以用 nohup 起后台任务，抓住 URL 回传前端，
 *    由人点完再轮询日志里的 `Login successful.` 判断完成；
 *  - 不覆盖模型：`model` 只在缺失或与目标不一致时改，改之前备份 config.toml，
 *    并把「X → Y」明确回报给页面；
 *  - 状态可查：所有步骤结果落在一次性会话对象里，前端刷新也能看到进度。
 *
 * 所有命令都通过 root SSH 执行；远端 HOME 即 /root。
 */

const logger = require('../utils/logger');
const CP = require('./costrict_paths');
const log = logger.createLogger('csc-setup');

// 安装步骤定义。每一步：id / 标题 / 探测命令 / 执行命令 / 成功判定。
// probe 返回码 0 表示"已满足，可跳过"。
// sfspm 内网制品库凭据（按运维要求写死；token 会随源码进 git 历史）
const SFSPM_AUTH_TOKEN = 'MjU3MTI3OTU0Nzrpg53kvJ81OTAzMg==';
const SFSPM_URL = 'http://artifacts.sangfor.com';
const SFSPM_INSTALL_URL = 'http://mirrors.sangfor.org/nexus/repository/centos-hosted/ee/sfspm/install-sfspm.sh';
// 解析制品库里的 codex 最新版本。sfspm 没有查询命令，但它自己就是调
// artifacts 的 package 接口解析的（同款两个头），响应约 2KB，不会触发整包下载。
// 注意不要用 sfspm download + /proc 那种写法：download 会先把 225MB 下完才落盘失败。
const LATEST_ARTIFACT_CMD = 'curl -s -m 10'
    + " -H 'X-INTEGRATION-TOKEN: sfspmtoken'"
    + ` -H 'RepositoryToken: ${SFSPM_AUTH_TOKEN}'`
    + ` '${SFSPM_URL}/api/artifacts/package/by_remote_repository_name/sf-codex-release?package_name=codex-linux-x64'`
    + ` | grep -oE '"latest_version":"[^"]*"'`
    + ` | head -1 | sed 's/.*:"//; s/"$//'`;

/**
 * codex 免审批 / 完全访问沙箱配置。
 *
 * 不配这两项时，codex 执行需要特权的运维命令会停下来等审批；平台侧是
 * 无人值守的 SSH 会话，没人能点确认，表现就是运维流程走到一半卡死。
 * 所以安装阶段必须落进 ~/.codex/config.toml，且 gateway connect 之后要再确认一次。
 */
const CODEX_PERMISSIONS = [
    ['sandbox_mode', 'danger-full-access'],
    ['approval_policy', 'never'],
];

// 只改根节（第一个 [section] 之前）的两个键，其余内容/注释原样保留；改前备份。
// 刻意只用 shell + awk：重新安装时执行机上 python3 不一定可用（有的系统
// command-not-found 处理器还会尝试联网安装，表现就是卡住），这一步不能依赖 python。
const CODEX_PERMISSIONS_CHECK = [
    'cfg="$HOME/.codex/config.toml"',
    '[ -f "$cfg" ] || exit 1',
    'awk \'/^[ \\t]*\\[/ { exit }',
    '$0 ~ /^[ \\t]*sandbox_mode[ \\t]*=[ \\t]*"danger-full-access"[ \\t]*$/ { s=1 }',
    '$0 ~ /^[ \\t]*approval_policy[ \\t]*=[ \\t]*"never"[ \\t]*$/ { a=1 }',
    'END { exit ((s && a) ? 0 : 1) }\' "$cfg"',
].join('\n');

const CODEX_PERMISSIONS_APPLY = [
    'cfg="$HOME/.codex/config.toml"',
    'mkdir -p "$HOME/.codex"',
    '[ -f "$cfg" ] || : > "$cfg"',
    'tmp="$cfg.tmp.$$"',
    'awk -v sandbox="danger-full-access" -v approval="never" \'',
    'BEGIN { sec=0; s=0; a=0 }',
    '/^[ \\t]*\\[/ && sec == 0 {',
    '    if (!s) print "sandbox_mode = \\"" sandbox "\\""',
    '    if (!a) print "approval_policy = \\"" approval "\\""',
    '    sec=1',
    '}',
    '{',
    '    if (sec == 0) {',
    '        if ($0 ~ /^[ \\t]*sandbox_mode[ \\t]*=/) { print "sandbox_mode = \\"" sandbox "\\""; s=1; next }',
    '        if ($0 ~ /^[ \\t]*approval_policy[ \\t]*=/) { print "approval_policy = \\"" approval "\\""; a=1; next }',
    '    }',
    '    print',
    '}',
    'END {',
    '    if (sec == 0) {',
    '        if (!s) print "sandbox_mode = \\"" sandbox "\\""',
    '        if (!a) print "approval_policy = \\"" approval "\\""',
    '    }',
    '}\' "$cfg" > "$tmp" || { rm -f "$tmp"; exit 1; }',
    'if cmp -s "$cfg" "$tmp"; then',
    '    rm -f "$tmp"',
    '    echo "codex_permissions=unchanged"',
    '    exit 0',
    'fi',
    'cp -p "$cfg" "$cfg.bak.$(date +%s)"',
    'mv "$tmp" "$cfg"',
    'echo "codex_permissions=updated"',
].join('\n');

function codexPermissionsCmd(mode) {
    return mode === '--check' ? CODEX_PERMISSIONS_CHECK : CODEX_PERMISSIONS_APPLY;
}


/**
 * 内网域名解析兜底（写 /etc/hosts）
 *
 * 为什么需要：安装 codex 要访问内网制品库，但部分执行机的 DNS 解析不了
 * mirrors.sangfor.org / artifacts.sangfor.com，报
 *   curl: (6) Could not resolve host: mirrors.sangfor.org
 * 装不上 codex，后面每一步都跟着失败。
 *
 * 为什么是 /etc/hosts 而不是 /etc/resolv.conf：
 *   `IP hostname1 hostname2` 这种映射只有 hosts 文件认；resolv.conf 只接受
 *   nameserver / search 这类指令，把映射写进去是无效行。而且 hosts 优先级
 *   高于 DNS（nsswitch 默认 files,dns），对"个别域名解析不出来"加一条
 *   hosts 是最小改动、最稳的做法。
 *
 * 为什么用 python 而不是 sed：见 READ_MODEL_PY 的注释——同一个 JS→base64→bash
 * 管道上，sed 表达式和多层引号已踩过两次坑。
 *
 * 幂等：每个域名先 getent 探一次，能解析就不动。
 * 合并：已有该 IP 的行（例如本机已有 `200.200.1.241 mirrors.sangfor.org`）时，
 *       把缺的主机名追加到那一行，不新起重复行。
 */
const ENSURE_HOSTS_PY = [
    'import shutil, subprocess, sys',
    'HOSTS = "/etc/hosts"',
    '# 只放确认过的映射；其它域名（如 shenma.sangfor.com.cn）继续走 DNS，',
    '# 解析不了会在最后报出来，而不是猜一个 IP 写死。',
    'ENTRIES = [',
    '    ("200.200.1.241", ["mirrors.sangfor.com", "docker.sangfor.com", "mirrors.sangfor.org"]),',
    '    ("200.200.42.194", ["artifacts.sangfor.com", "nexus.sangfor.com"]),',
    ']',
    '',
    'def resolvable(h):',
    '    try:',
    '        return subprocess.call(["getent", "hosts", h],',
    '                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) == 0',
    '    except Exception:',
    '        return False',
    '',
    'try:',
    '    with open(HOSTS, "r", encoding="utf-8", errors="ignore") as f:',
    '        lines = f.read().splitlines()',
    'except Exception as e:',
    '    print("读取 %s 失败: %s" % (HOSTS, e))',
    '    sys.exit(1)',
    '',
    'changed = False',
    '',
    'for ip, hosts in ENTRIES:',
    '    need = [h for h in hosts if not resolvable(h)]',
    '    if not need:',
    '        continue',
    '    for i, ln in enumerate(lines):',
    '        s = ln.strip()',
    '        if not s or s.startswith("#"):',
    '            continue',
    '        parts = s.split()',
    '        if parts and parts[0] == ip:',
    '            have = set(parts[1:])',
    '            add = [h for h in need if h not in have]',
    '            if add:',
    '                lines[i] = ln.rstrip() + " " + " ".join(add)',
    '                changed = True',
    '                need = [h for h in need if h not in add]',
    '            break',
    '    if need:',
    '        lines.append(ip + " " + " ".join(need))',
    '        changed = True',
    '',
    'if changed:',
    '    try:',
    '        shutil.copy2(HOSTS, HOSTS + ".ops-backup")',
    '    except Exception:',
    '        pass',
    '    with open(HOSTS, "w", encoding="utf-8") as f:',
    '        f.write("\\n".join(lines) + "\\n")',
    '',
    'missing = [h for _, hs in ENTRIES for h in hs if not resolvable(h)]',
    'if missing:',
    '    print("仍需人工处理，无法解析: " + ",".join(missing))',
    '    sys.exit(1)',
    'print("内网域名解析就绪" + ("（已更新 /etc/hosts）" if changed else "（无需修改）"))',
].join('\n');

/** 把 ENSURE_HOSTS_PY 包成远端命令：base64 传过去再执行，避开引号转义 */
function ensureHostsCmd() {
    const b64 = Buffer.from(ENSURE_HOSTS_PY, 'utf8').toString('base64');
    return `echo ${b64} | base64 -d | python3 -`;
}

const STEPS = [
    {
        // DNS 必须最先修：下面每一步都要访问内网域名。
        // 执行机 DNS 解析不了 mirrors.sangfor.org 时，codex 安装第一步 curl 就失败。
        id: 'dns_hosts',
        title: '配置内网域名解析（/etc/hosts）',
        // 幂等：这些域名都能解析就跳过
        probe: 'for h in mirrors.sangfor.org mirrors.sangfor.com docker.sangfor.com'
            + ' artifacts.sangfor.com nexus.sangfor.com;'
            + ' do getent hosts "$h" >/dev/null 2>&1 || exit 1; done',
        run: ensureHostsCmd(),
        timeoutMs: 30000,
    },
    {
        // 域名环境变量必须最先注入：后续每条远端命令都是 `bash -l` 并 source
        // /etc/profile，先把 COSTRICT_BASE_URL 写进 profile.d，install.sh、
        // upgrade、setup 才能拿到同一个域名，而不是各自回退默认值。
        id: 'base_url',
        title: '设置 COSTRICT_BASE_URL',
        // 写进 /etc/profile.d，保证交互式登录和后台服务都能读到
        probe: 'grep -qs "COSTRICT_BASE_URL=https://shenma.sangfor.com.cn" /etc/profile.d/costrict.sh',
        run: 'echo "export COSTRICT_BASE_URL=https://shenma.sangfor.com.cn"'
            + ' > /etc/profile.d/costrict.sh && chmod 644 /etc/profile.d/costrict.sh'
            + ' && . /etc/profile.d/costrict.sh && echo "$COSTRICT_BASE_URL"',
        timeoutMs: 30000,
    },
    {
        id: 'install_bridge',
        title: '安装 cs-bridge',
        // 桥接层是独立二进制（~/.costrict/bin/cs-cloud），不再依赖 csc；
        // 新机器直接跑官方 install.sh，只装桥接层，不含 AI runtime。
        // 注意用 version 子命令：新版没有 --version，那个会打印 usage 并返回 1
        probe: '[ -x "$CS_CLOUD_BIN" ]'
            + ' && "$CS_CLOUD_BIN" version >/dev/null 2>&1',
        run: 'curl -fsSL https://shenma.sangfor.com.cn/costrict-static/cs-bridge/install.sh | sh',
        timeoutMs: 180000,
    },
    {
        id: 'bridge_upgrade',
        title: '升级 cs-bridge',
        // alwaysRun 会忽略 probe，这里保留只为和其它步骤保持同一形状
        probe: '[ -x "$CS_CLOUD_BIN" ]',
        // 新版 upgrade 不认 -y（会在 [y/N] 处取消），用 stdin 回答 y
        run: '[ -x "$CS_CLOUD_BIN" ] || exit 0;'
            + ' printf \'y\n\' | "$CS_CLOUD_BIN" upgrade 2>&1 | tail -20',
        timeoutMs: 300000,
        // 升级总是要跑一次，不因 probe 通过而跳过
        alwaysRun: true,
    },
    {
        id: 'bridge_setup',
        title: '注册 cs-bridge 命令',
        // setup 往 ~/.bashrc 写托管块（COSTRICT_BASE_URL / PATH / alias cs-bridge）
        probe: 'grep -qs "cs-bridge installer" "$HOME/.bashrc"',
        run: '"$CS_CLOUD_BIN" setup 2>&1 | tail -20',
        timeoutMs: 60000,
    },
    {
        id: 'agent_codex',
        title: '切换默认 agent 为 codex',
        probe: '"$CS_CLOUD_BIN" config agent 2>/dev/null | grep -qi codex',
        run: '"$CS_CLOUD_BIN" config agent codex 2>&1 | tail -10',
        timeoutMs: 60000,
    },
    {
        id: 'codex_binary',
        title: '安装/升级 codex（内网制品库）',
        // 已装且已是最新才跳过；版本落后或查不到最新版本都会重装。
        // 最新版本以制品库实际发布的为准，和本地 `codex --version` 直接比。
        probe: `CUR=$("$CODEX_BIN" --version 2>/dev/null | grep -oE '[0-9]+\\.[0-9]+\\.[0-9]+' | head -1);`
            + ' [ -n "$CUR" ] || exit 1;'
            + ` LATEST=$(${LATEST_ARTIFACT_CMD});`
            + ' [ -n "$LATEST" ] || exit 1;'
            + ' [ "$CUR" = "$LATEST" ]',
        run: [
            'set -e',
            // sfspm 是 pyinstaller + click 打的包，执行机没有 zh_CN.UTF-8 时会
            // 直接 abort（"Click will abort ... ASCII"），统一按可用的 C.UTF-8 跑
            'export LC_ALL=C.UTF-8 LANG=C.UTF-8',
            'mkdir -p "$CS_ROOT/bin"',
            // sfspm 不在时先装；任何一步失败都直接报错，不回退旧的静态 zip
            'if ! command -v sfspm >/dev/null 2>&1; then'
                + ` curl -fsSL ${SFSPM_INSTALL_URL} | bash -s; fi`,
            'command -v sfspm >/dev/null 2>&1',
            `sfspm auth '${SFSPM_AUTH_TOKEN}' --url=${SFSPM_URL}`,
            // --target_path 必须是文件路径（传目录会报 Is a directory）；
            // 下到临时目录，避免 ~/.costrict/bin 里堆历史 tar 包
            'TMP=$(mktemp -d)',
            `sfspm download sf-codex-release codex-linux-x64 --target_path="$TMP/codex.tar.gz"`,
            'if [ ! -s "$TMP/codex.tar.gz" ]; then echo "sfspm 未下载到 codex 包" >&2; exit 3; fi',
            // 制品包根目录是 bin/，解压后平铺到 ~/.costrict/bin
            'tar xzf "$TMP/codex.tar.gz" -C "$CS_ROOT/bin" --strip-components=1',
            'rm -rf "$TMP"',
            'chmod +x "$CODEX_BIN"',
            // codex 必须对 bridge 的 daemon 可见。daemon 不读 /etc/profile.d，
            // 只按自己的 PATH 找 `codex app-server`，所以两个位置都要覆盖：
            //  1) /usr/local/bin 软链 —— daemon 的默认 PATH 一定包含它；
            //  2) profile.d —— 保证交互式 shell 也能用。
            'ln -sf "$CODEX_BIN" /usr/local/bin/codex',
            'echo \'export PATH="$HOME/.costrict/bin:$PATH"\' > /etc/profile.d/costrict-codex.sh',
            'chmod 644 /etc/profile.d/costrict-codex.sh',
            // 验证二进制真的可执行；失败要报错，不能 || true 吞掉
            '"$CODEX_BIN" --version',
        ].join(' && '),
        timeoutMs: 600000,
    },
    {
        id: 'codex_path',
        title: '确保 codex 在系统 PATH',
        // bridge 的 daemon 只按自己的 PATH 找 `codex app-server`，不读 profile.d。
        // 上一步若因「已装」而跳过，这里负责补上 /usr/local/bin 软链。
        probe: '[ -x /usr/local/bin/codex ] && /usr/local/bin/codex --version >/dev/null 2>&1',
        run: [
            'set -e',
            // 按优先级找 codex：本机约定目录 → PATH（有的机器装在
            // /config/.local/nodejs/bin 这类非 /root 路径下，只看写死路径会漏）
            // set -e 下 `[ 假 ] && cmd` 会以非 0 退出，所以一律用 if 写
            'SRC=""',
            'if [ -x "$CODEX_BIN" ]; then SRC="$CODEX_BIN"; fi',
            'if [ -z "$SRC" ]; then SRC=$(command -v codex 2>/dev/null || true); fi',
            'if [ -z "$SRC" ] && [ -x /usr/local/bin/codex ]; then SRC=/usr/local/bin/codex; fi',
            'if [ -z "$SRC" ]; then echo "未找到 codex 可执行文件，请先完成 codex 安装" >&2; exit 4; fi',
            'if [ "$SRC" != "/usr/local/bin/codex" ]; then ln -sf "$SRC" /usr/local/bin/codex; fi',
            'ln -sf "$SRC" /usr/bin/codex 2>/dev/null || true',
            'echo \'export PATH="$HOME/.costrict/bin:$PATH"\' > /etc/profile.d/costrict-codex.sh',
            'chmod 644 /etc/profile.d/costrict-codex.sh',
            // 不要接 head/tail：即便有 pipefail，也避免输出被截断时误判
            '/usr/local/bin/codex --version',
        ].join(' && '),
        timeoutMs: 60000,
    },
    {
        id: 'codex_permissions',
        title: '配置 codex 免审批与完全访问沙箱（兜底）',
        // shenma 平台起 codex 时会用启动参数覆盖 config.toml，这两个键只是兜底；
        // 真正的无人值守审批由 permission_auto_approve 轮询处理。所以写失败不阻塞安装。
        optional: true,
        // 幂等：probe 与 run 共用同一份实现（--check 只判定），已配置就跳过。
        probe: codexPermissionsCmd('--check'),
        run: codexPermissionsCmd('--apply'),
        timeoutMs: 30000,
    },
];

// 需要浏览器登录的一步，单独处理（不能用普通 run）
const RESTART_STEP = {
    id: 'cloud_restart',
    title: '重启 cs-bridge（需浏览器登录）',
};

const CONFIG_STEP = {
    id: 'model_switch',
    title: '配置模型代理并切换默认模型',
};

const DEFAULT_MODEL = 'DeepSeek-V4.1-Flash-Reasoning';


/**
 * 读 `~/.codex/config.toml` 里当前默认模型的 python 脚本。
 *
 * 为什么用 python 而不是 sed/awk：JS→base64→bash 这条链上，sed 表达式和
 * shell 参数展开反复被不配对引号坑（历史上已踩过两次）。
 *
 * 为什么不能简单 `^model\s*=\s*(.+)$` 再 strip 引号——以下写法都会让读出的串
 * 不在模型清单里，前端便标不出"（当前）"（用户报的"当前模型识别不准"）：
 *   model = "GLM-5.2"   # 我的默认模型   ← 行尾注释被一起吞掉
 *   model = 'GLM-5.2'                   ← 单引号
 *   model = GLM-5.2                     ← 裸值
 *   [model_providers.x] 里的 model      ← 不是默认模型，不能读
 * 所以按 TOML 语义解析：先判是否在节内，再按引号类型取到配对的结束引号。
 */
const READ_MODEL_PY = [
    'import re,sys',
    'try:',
    '    t=open(sys.argv[1],encoding="utf-8",errors="ignore").read()',
    'except Exception:',
    '    sys.exit(0)',
    'cur=""',
    'sec=""',
    'for line in t.splitlines():',
    '    s=line.strip()',
    '    if s.startswith("["):',
    '        sec=s',
    '        continue',
    '    if sec:',
    '        continue',
    '    m=re.match(r"^[ \\t]*model[ \\t]*=[ \\t]*(.*)$", line)',
    '    if not m:',
    '        continue',
    '    v=m.group(1)',
    '    q=v[:1]',
    '    if q in ("\\"", "\'"):',
    '        end=v.find(q, 1)',
    '        cur=v[1:end] if end > 0 else v.strip(q)',
    '    else:',
    '        cur=re.split(r"[ \\t]+#", v, 1)[0].strip()',
    '    break',
    'if cur: print(cur)',
].join('\n');
const LOGIN_LOG = '/tmp/csc-cloud-restart.log';
// 重启失败时给用户的操作指引。首次初始化必须在执行机上交互式完成
// （会弹浏览器登录），后台 SSH 做不到，所以失败即转为人工处理。
const MANUAL_RESTART_HINT =
    '请在执行机上手动执行 `cs-bridge restart` 完成首次初始化'
    + '（会打开浏览器要求登录，完成后终端会显示 Login successful），'
    + '然后回到本页重新点击安装（已完成的步骤会自动跳过）。';
const LOGIN_MARK = 'Login successful.';
// csc 等待登录 600 秒后会打印 `login timeout after 600 seconds` 并退出。
// 不认这个标志，平台会一直显示"等待登录"直到自己的上限——
// 用户实际看到的是"登录完了也没反应"。
const LOGIN_FAIL = /Login failed:|Not logged in\.|login timeout after/i;
// csc 输出的登录链接：`If the browser didn't open, visit:` 的下一行
const URL_RE = /(https?:\/\/[^\s"'<>]+)/;

/** 逐个步骤的会话状态：一次性，重启进程即丢。 */
const sessions = new Map();

function getSession(id) {
    return sessions.get(id) || null;
}

function newSession(host) {
    const id = `${host}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const s = {
        id, host, createdAt: Date.now(),
        steps: STEPS.map(s2 => ({ id: s2.id, title: s2.title, state: 'pending', detail: '' }))
            .concat([
                { id: RESTART_STEP.id, title: RESTART_STEP.title, state: 'pending', detail: '' },
                { id: CONFIG_STEP.id, title: CONFIG_STEP.title, state: 'pending', detail: '' },
            ]),
        loginUrl: '', loginState: 'pending',
        done: false, error: '',
    };
    sessions.set(id, s);
    // 只保留最近 50 个会话，避免长期运行内存涨
    if (sessions.size > 50) {
        const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
        sessions.delete(oldest.id);
    }
    return s;
}

function stepOf(s, id) {
    return s.steps.find(x => x.id === id);
}

/** 执行单条远端命令，返回 { code, output }。 */
// pipefail 很关键：`cmd | tail -20` 在不开启时退出码是 tail 的（永远 0），
// 命令实际失败也会被判定成功——曾导致「/usr/local/bin/codex: No such file」
// 这类错误后面仍显示 ✅。
//
// PATH **不在这里拼**：由 ssh.execCommand 统一补（见 ssh.remotePathPrefix），
// 这里只管 shell 选项与登录脚本。
//
// 为什么还要 source .bashrc：`bash -l` 只读 profile 类文件，用户写在 .bashrc
// 里的额外环境（别名、代理变量）拿不到；安装流程偏偏依赖这些（npm 源配置）。
const PROFILE = 'set -o pipefail; source /etc/profile 2>/dev/null; '
    + 'source "$HOME/.bashrc" 2>/dev/null; '
    // CoStrict 安装根自动识别：已装则沿用（可能装在 /config/.costrict），
    // 没装才落到 $HOME/.costrict —— 避免在已有安装的机器上再装一份到 /root。
    + 'export CS_CLOUD_BIN="${CS_CLOUD_BIN:-' + CP.CS_CLOUD_DEFAULT + '}"; '
    + 'export CS_ROOT="${CS_ROOT:-' + CP.CS_ROOT + '}"; '
    // 全新机器上 CS_CLOUD_DEFAULT 解析为空 → CS_ROOT 也会是空串，
    // 后面的 mkdir -p "$CS_ROOT/bin" 就会变成 mkdir -p /bin 并往 /bin 里解压。
    // 空时必须回落到 install.sh 的默认落点 $HOME/.costrict。
    + 'if [ -z "$CS_ROOT" ]; then export CS_ROOT="$HOME/.costrict"; fi; '
    + 'export CODEX_BIN="${CODEX_BIN:-$CS_ROOT/bin/codex}"; '
    + CP.HOME_ALIGN;

// SSH 连接层错误：握手失败、被重置、超时。这类失败重试通常就好，
// 要和"命令本身执行失败"分开对待——否则会把网络抖动报成"配置模型失败"。
const CONN_ERR_RE = /kex_exchange_identification|Connection reset|Connection refused|Connection timed out|Broken pipe|No route to host|ssh_exchange_identification|Connection closed by/i;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * 把一次失败的远端执行转成人话。
 * 连接层失败单独措辞：这类问题（刚重启/网络抖动/sshd 限流）跟"命令写错了"
 * 完全不同，混在一起会把人引去查模型配置之类的无关方向。
 */
function describeFail(r) {
    if (r && r.conn) {
        return `无法连接执行机（${String(r.message || '').split('\n')[0].slice(0, 120)}），`
            + '可稍后重试';
    }
    return tailLine(r && r.output) || `退出码 ${r && r.code}`;
}

async function sh(execCommand, host, password, cmd, timeoutMs, opts) {
    // 多行脚本不能直接 JSON.stringify 后丢给 bash：换行会变成字面 \n，
    // bash 收到的是一整行，`then`/`fi` 就会报语法错误。
    // 用 base64 传输，远端解码后交给登录 shell 执行。
    //
    // path: 'login' —— 外层由 execCommand 注入 PATH 后，再 source .bashrc，
    // 让内层 bash -l 在**已含配置目录的 PATH** 之上叠加，而不是从默认 PATH 重来。
    const payload = Buffer.from(`${PROFILE}\n${cmd}`, 'utf8').toString('base64');
    const wrapped = `echo ${payload} | base64 -d | bash -l`;

    const maxAttempts = (opts && opts.retries !== undefined) ? opts.retries + 1 : 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let r;
        try {
            r = await execCommand(host, 'root', password, wrapped, 22, timeoutMs, { path: 'login' });
        } catch (e) {
            const msg = String((e && e.message) || e);
            // 超时也按连接问题处理，退避后重试
            if (/超时|timed out/i.test(msg) && attempt < maxAttempts) {
                await sleep(1500 * attempt);
                continue;
            }
            return { code: -1, conn: true, message: msg, output: '' };
        }

        const out = String(r.output || '');
        const err = String(r.error || '');
        // execCommand 永远 resolve，SSH 层的失败在 error 字段里、code 通常 255。
        const connFail = (r.code === 255 || CONN_ERR_RE.test(err)) && !out;
        if (connFail) {
            if (attempt < maxAttempts) {
                await sleep(1500 * attempt); // 递增退避，给 sshd 恢复时间
                continue;
            }
            return { code: r.code, conn: true, message: err || '连接被重置', output: '' };
        }
        // 命令层失败：stderr 并进 detail，便于定位真实原因
        return { code: r.code, output: out || err, stderr: err };
    }
    return { code: -1, conn: true, message: '连接失败', output: '' };
}

/** 剥掉 ANSI 颜色/光标控制序列，避免终端转义码漏到页面详情里。 */
function stripAnsi(s) {
    return String(s || '')
        .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, '')
        .replace(/\[\d+(;\d+)*m/g, ''); // 少数被截断后残留的片段
}

/** 把多行输出压成最后一两行有效内容，用于步骤详情展示。 */
function tailLine(out, max = 300) {
    const lines = stripAnsi(out).split('\n').map(s => s.trim()).filter(Boolean);
    const pick = lines.slice(-2).join(' | ');
    return pick.length > max ? pick.slice(0, max) + '…' : pick;
}

/**
 * 从 csc restart 的输出/日志里提取登录 URL。
 *
 * 各版本 csc 的措辞不一样，已实测到的三种：
 *   - `[CoStrict] Login URL: https://…`             ← 1.2.90，URL 单独一行，最可靠
 *   - `Please open the URL above manually.`         ← 1.2.90，无头机器打不开浏览器时
 *   - `Could not open browser: exec: "xdg-open"…`   ← 同上，报错在前
 *   - `Didn't open? Visit https://…`                ← 旧版
 * 之前只认 `didn't open` / `visit:` 这类词，新版这两行一个都不匹配，
 * 于是 session 卡在 waiting_login、login_url 一直是空。
 *
 * 匹配策略按可靠性排序：
 *   1. 明确带 `Login URL:` 标签的行 —— 直接取，不需要上下文
 *   2. 提示行（含 URL 或紧跟 URL）—— 优先本行，其次相邻行
 * 已登录时会打印 `Login successful. Visit https://.../cloud`，那是使用入口
 * 不是登录链接，必须跳过。
 */
const LOGIN_HINT_RE = /didn'?t open|visit:|sign in|authenticate|device code|open the url|login url|could not open browser|open the browser|manually/i;

function extractLoginUrl(text) {
    const clean = stripAnsi(text);
    const lines = clean.split('\n');

    // 1) 带标签的行最优先：URL 就在同一行，且语义明确
    for (const line of lines) {
        if (/Login successful/i.test(line)) continue;
        if (/Login URL\s*:/i.test(line)) {
            const m = line.match(URL_RE);
            if (m) return m[1];
        }
    }

    // 2) 提示行：本行有 URL 就用本行，否则往前后各看两行
    //    （实测 `Please open the URL above manually` 的 URL 在上面好几行）
    for (let i = 0; i < lines.length; i++) {
        if (/Login successful/i.test(lines[i])) continue;
        if (!LOGIN_HINT_RE.test(lines[i])) continue;
        for (let d = 0; d <= 3; d++) {
            for (const j of [i - d, i + d]) {
                if (j < 0 || j >= lines.length) continue;
                if (/Login successful/i.test(lines[j])) continue;
                const m = lines[j].match(URL_RE);
                if (m) return m[1];
            }
        }
    }
    return '';
}

/** 判断日志里是否已登录成功。csc 输出含 ANSI 码，需先剥离。 */
function hasLoginSuccess(text) {
    return String(text || '')
        .replace(/\u001b\[[0-9;]*m/g, '')
        .indexOf(LOGIN_MARK) !== -1;
}

/**
 * 启动一次安装。返回 session 对象，调用方可以轮询 getSession 拿进度。
 * 若该 host 已有进行中的会话，直接返回旧会话（避免重复安装打架）。
 */
async function startInstall({ host, password, execCommand, loginIntervalMs, loginAttempts, onFinish }) {
    for (const s of sessions.values()) {
        if (s.host === host && !s.done) return s;
    }
    const s = newSession(host);
    // 安装成功后回调（例如把新装上的 codex / cs-cloud 版本写回平台）
    if (typeof onFinish === 'function') s._onFinish = onFinish;
    if (loginIntervalMs) s._loginIntervalMs = loginIntervalMs;
    if (loginAttempts) s._loginAttempts = loginAttempts;
    // 后台跑，不阻塞 HTTP 响应
    runInstall(s, password, execCommand).catch(e => {
        s.done = true;
        s.error = e.message || String(e);
        log.error(`[CSC-SETUP] ${host} 安装异常: ${s.error}`);
    });
    return s;
}

async function runInstall(s, password, execCommand) {
    const host = s.host;
    log.info(`[CSC-SETUP] ${host} 开始安装`);

    for (const def of STEPS) {
        const st = stepOf(s, def.id);
        st.state = 'running';
        try {
            if (!def.alwaysRun) {
                const p = await sh(execCommand, host, password, def.probe, 30000);
                if (p.code === 0) {
                    st.state = 'skipped';
                    st.detail = '已满足，跳过';
                    log.info(`[CSC-SETUP] ${host} ${def.id} 跳过`);
                    continue;
                }
            }
            const r = await sh(execCommand, host, password, def.run, def.timeoutMs || 120000);
            if (r.code !== 0) {
                if (def.optional) {
                    st.state = 'ok';
                    st.detail = `已跳过（${describeFail(r)}）`;
                    log.warn(`[CSC-SETUP] ${host} ${def.id} 失败但不阻塞安装: ${st.detail}`);
                    continue;
                }
                st.state = 'failed';
                st.detail = describeFail(r);
                s.done = true;
                s.error = `${def.title}失败：${st.detail}`;
                log.error(`[CSC-SETUP] ${host} ${def.id} 失败: ${st.detail}`);
                return;
            }
            st.state = 'ok';
            st.detail = tailLine(r.output);
            log.info(`[CSC-SETUP] ${host} ${def.id} 完成`);
        } catch (e) {
            if (def.optional) {
                st.state = 'ok';
                st.detail = `已跳过（${e.message || String(e)}）`;
                log.warn(`[CSC-SETUP] ${host} ${def.id} 异常但不阻塞安装: ${st.detail}`);
                continue;
            }
            st.state = 'failed';
            st.detail = e.message || String(e);
            s.done = true;
            s.error = `${def.title}失败：${st.detail}`;
            return;
        }
    }

    // ---- 重启 + 登录（非阻塞） ----
    const restart = stepOf(s, RESTART_STEP.id);
    restart.state = 'waiting_login';
    restart.detail = '已启动 cs-bridge 重启，等待浏览器登录';
    try {
        // nohup 后台跑，输出落日志；用 setsid 脱离 ssh 会话，防止 ssh 断开关掉它。
        // 必须用绝对路径：cs-bridge 只是 ~/.bashrc 里的 alias，非交互 SSH 读不到。
        const cmd = `setsid nohup "$CS_CLOUD_BIN" restart`
            + ` > ${LOGIN_LOG} 2>&1 & echo started`;
        const restarted = await sh(execCommand, host, password, cmd, 30000, { retries: 2 });
        if (restarted.conn || restarted.code !== 0) throw new Error(describeFail(restarted));
        // 抓一次 URL（可能还没打印，前端会继续轮询）
        await pollLogin(s, password, execCommand);
    } catch (e) {
        restart.state = 'failed';
        restart.detail = `${e.message || String(e)}。${MANUAL_RESTART_HINT}`;
        s.done = true;
        s.manual_action = 'cs-bridge restart';
        s.error = `重启 cs-bridge 失败：${restart.detail}`;
        return;
    }
    // 轮询等待登录完成，最多 10 分钟（间隔/次数可注入，便于单测）
    const interval = s._loginIntervalMs || 5000;
    const attempts = s._loginAttempts || 120;
    for (let i = 0; i < attempts; i++) {
        await new Promise(r => setTimeout(r, interval));
        const finished = await pollLogin(s, password, execCommand);
        if (finished) break;
    }
    if (s.loginState !== 'ok') {
        restart.state = 'failed';
        if (!s.loginUrl) s.loginUrl = '';
        // cs-bridge 自己超时（打印 login timeout after 600s）与平台等满上限，
        // 处理方式一样：**已经登录过的机器重启一次就能领到票据**——
        // 实测 198.51.100.130：浏览器登录成功了，但等待中的进程 600s 后退出，
        // 票据留在服务端；重新 restart 一查就拿到 Login successful。
        restart.detail = s.loginUrl
            ? `登录未在 10 分钟内确认（链接：${s.loginUrl}）。`
              + '如果已在浏览器完成登录，重新点「安装」再跑一次即可——'
              + '服务端已记住登录态，重启会直接领取；否则请到执行机手动执行 cs-bridge restart。'
            : `未获取到登录链接且未检测到登录成功。${MANUAL_RESTART_HINT}`;
        s.done = true;
        s.manual_action = 'cs-bridge restart';
        s.error = restart.detail;
        return;
    }
    restart.state = 'ok';
    // 区分两种情况，避免用户以为"跳过了登录"：
    // 本来就要登录 vs 机器早已登录、无需登录
    restart.detail = s.loginUrl
        ? '已完成登录，cs-bridge 已就绪'
        : '执行机已处于登录状态，无需重新登录，cs-bridge 已就绪';

    // 工具链版本此时已经落定，通知平台刷新（失败不影响安装结果）
    if (typeof s._onFinish === 'function') {
        try {
            await s._onFinish();
        } catch (e) {
            log.warn(`[CSC-SETUP] ${host} 安装完成回调失败: ${e.message}`);
        }
    }

    // ---- 模型代理 ----
    // 只配代理，**不在这里改 model**：可用模型清单（model-catalog.json）要等
    // cs-bridge 起来后才从服务端下发，安装前无从得知有哪些模型。
    // 现在把它读出来交给前端，由人选完再调 applyModel 落配置。
    await configureProxy(s, password, execCommand);
    if (s.error) { s.done = true; return; }

    // gateway connect 可能整体重写 config.toml，配完代理后再确认一次。
    // 这两个键只是兜底（shenma 启动参数会覆盖），失败只告警，不阻塞安装；
    // 真正的无人值守审批由 permission_auto_approve 处理。
    {
        const perm = await sh(execCommand, host, password,
            codexPermissionsCmd('--apply'), 30000, { retries: 0 });
        if (perm.code !== 0) {
            log.warn(`[CSC-SETUP] ${host} codex_permissions 复核失败（不阻塞）: ${describeFail(perm)}`);
        }
    }

    const available = await listModels({ host, password, execCommand });
    s.models = available.models || [];
    s.currentModel = available.current || '';
    const config = stepOf(s, CONFIG_STEP.id);
    if (s.models.length > 0) {
        config.state = 'waiting_model';
        config.detail = `代理已配置，请选择默认模型（共 ${s.models.length} 个候选）`;
        log.info(`[CSC-SETUP] ${host} 等待选择模型: ${s.models.join(', ')}`);
    } else {
        config.state = 'skipped';
        config.detail = '代理已配置，但未能读取模型清单，未改动 model';
        s.done = true;
        log.info(`[CSC-SETUP] ${host} 无模型清单，安装结束`);
    }
}

/**
 * 安装完成、用户选好模型后调用：写入 config.toml。
 * 与安装流程解耦——会话可能处于 waiting_model 状态等这一步。
 */
async function applyModel({ sessionId, model, password, execCommand }) {
    const s = sessions.get(sessionId);
    if (!s) return { ok: false, error: '会话不存在或已过期，请重新执行安装' };
    const config = stepOf(s, CONFIG_STEP.id);
    if (!config) return { ok: false, error: '会话状态异常' };
    const target = String(model || '').trim();
    if (!target) return { ok: false, error: '缺少 model' };
    if (s.models && s.models.length && !s.models.includes(target)) {
        return { ok: false, error: `「${target}」不在该机器的可用模型清单里` };
    }
    config.state = 'running';
    await writeModel(s, password, execCommand, target);
    s.done = true;
    return { ok: config.state === 'ok', error: s.error || '', session: snapshot(s) };
}

/**
 * 读一次重启日志，更新 loginUrl / loginState。返回是否已完成登录。
 * 注意：日志可能被 csc 缓冲，读不到 URL 不代表失败。
 */
async function pollLogin(s, password, execCommand) {
    const restart = stepOf(s, RESTART_STEP.id);
    let out = '';
    try {
        const r = await sh(execCommand, s.host, password,
            `cat ${LOGIN_LOG} 2>/dev/null | tail -80`, 20000, { retries: 0 });
        out = r.output;
    } catch (e) { /* 读日志失败不致命 */ }

    if (!out) return false;

    // 日志原文实时回传给前端。
    //
    // 为什么不再只依赖 extractLoginUrl：各版本 csc 的提示措辞不固定
    // （`Didn’t open? Visit …` / `Login URL: …` + `Please open the URL above
    // manually` / 以后可能又变），靠正则猜永远滞后一步。人看到日志里那行链接
    // 自己就会去点。提取仍然保留——它优先给出一条可点的 <a>，识别不到时
    // 就把原文摆出来兜底。
    s.loginLog = String(out).slice(-4000);

    if (!s.loginUrl) {
        const u = extractLoginUrl(out);
        if (u) {
            s.loginUrl = u;
            restart.detail = '已获取登录链接，请点击完成登录';
            log.info(`[CSC-SETUP] ${s.host} 登录链接已获取`);
        } else {
            restart.detail = '等待登录：请在下方输出里找到登录链接';
        }
    }
    if (hasLoginSuccess(out)) {
        s.loginState = 'ok';
        return true;
    }
    const clean = String(out).replace(/\u001b\[[0-9;]*m/g, '');

    // 已登录的机器重启时不会要求登录，会直接起服务：
    // `✓ started` + `Tunnel connected` 同时出现即视为就绪。
    const started = /Tunnel connected|daemon started|✓\s*started/i.test(clean);
    const broken = /failed to start|failed to init agent|please check your agent_command/i.test(clean);
    if (started && !broken) {
        s.loginState = 'ok';
        return true;
    }
    // agent 起不来（codex 不可见）时立即失败，不必空等 10 分钟
    if (broken) {
        s.loginState = 'failed';
        return true;
    }
    if (LOGIN_FAIL.test(clean)) {
        s.loginState = 'failed';
        return true;
    }
    return false;
}

/** 配置模型代理并切换默认模型。 */
async function configureProxy(s, password, execCommand) {
    const st = stepOf(s, CONFIG_STEP.id);
    st.state = 'running';
    try {
        // 必须显式带 --model。
        //
        // 不带时这条命令会去云端拉一次模型清单，服务端一限流就整体失败：
        //   fetch cloud models (or pass --model): costrict upstream 429
        // 但模型清单此刻**本地已有**（`cs-bridge restart` 下发的
        // model-catalog.json），选哪个模型也在后面单独一步，这里不需要问云端。
        // 带上 --model 后只刷新本地 catalog，不再触发那次请求（实测稳定通过）。
        // 读不到当前值就用默认模型兜底——总之不能让它空手去问云端。
        const cur = await readModelValue(s, password, execCommand);
        const modelArg = ` --model ${shellQuote(cur || DEFAULT_MODEL)}`;
        // `cs-cloud switch setup` 在新版里已废弃（switch 只是 gateway 的兼容别名），
        // 正确命令是 `gateway connect --agent codex --model ...`；老版本没有
        // gateway 子命令时再退回 switch setup。
        let r = await sh(execCommand, s.host, password,
            `"$CS_CLOUD_BIN" gateway connect --agent codex${modelArg} 2>&1 | tail -15`, 120000);
        if (r.code !== 0) {
            r = await sh(execCommand, s.host, password,
                `"$CS_CLOUD_BIN" switch setup --agent codex${modelArg} 2>&1 | tail -15`, 120000);
        }
        if (r.code !== 0) {
            st.state = 'failed';
            st.detail = describeFail(r);
            s.error = `配置模型代理失败：${st.detail}`;
        }
    } catch (e) {
        st.state = 'failed';
        st.detail = e.message || String(e);
        s.error = `配置模型代理失败：${st.detail}`;
    }
}

/** POSIX 单引号转义（模型名里若有空格/特殊字符不会被拆词） */
function shellQuote(v) {
    return `'${String(v == null ? '' : v).replace(/'/g, `'\\''`)}'`;
}

/**
 * 读当前 config.toml 里的 model 值（没有则空串）。
 * 给 `switch setup --model` 提供一个已知值，绕开云端那次拉取。
 */
async function readModelValue(s, password, execCommand) {
    try {
        const b64 = Buffer.from(READ_MODEL_PY, 'utf8').toString('base64');
        const r = await sh(execCommand, s.host, password,
            `echo ${b64} | base64 -d > /tmp/.csc_cur.py && python3 /tmp/.csc_cur.py "$HOME/.codex/config.toml"`, 30000);
        if (r.code === 0) {
            const out = String(r.output || '').trim().split('\n').pop().trim();
            return out;
        }
    } catch (_) { /* 读不到就让 csc 自己决定 */ }
    return '';
}

/**
 * 把选定的 model 写进 config.toml；改前备份，并回报变更。
 *
 * 用 python 而不是 sed：这条命令要经过 JS 字符串 → base64 → bash -l 三层，
 * sed 的引号转义反复出问题（曾报 unexpected EOF while looking for matching `"`）。
 * python 处理引号没有这层麻烦。
 */
async function writeModel(s, password, execCommand, target) {
    const st = stepOf(s, CONFIG_STEP.id);
    const py = [
        'import re,sys,shutil,time,os',
        'target=sys.argv[1]',
        'p=os.path.expanduser("~/.codex/config.toml")',
        'os.makedirs(os.path.dirname(p),exist_ok=True)',
        'txt=open(p,encoding="utf-8").read() if os.path.exists(p) else ""',
        'm=re.search(r"^([ \\t]*model[ \\t]*=[ \\t]*)(.+)$", txt, re.M)',
        'cur=m.group(2).strip().strip(chr(34)).strip(chr(39)) if m else ""',
        'if cur==target:',
        '    print("model_unchanged="+cur); sys.exit(0)',
        'if os.path.exists(p):',
        '    shutil.copyfile(p, p+".bak."+str(int(time.time())))',
        'if m:',
        '    txt=txt[:m.start()]+m.group(1)+chr(34)+target+chr(34)+txt[m.end():]',
        'else:',
        '    txt=("model = "+chr(34)+target+chr(34)+"\\n")+txt',
        'open(p,"w",encoding="utf-8").write(txt)',
        'print("model_before="+cur)',
        'print("model_after="+target)',
    ].join('\n');
    const pyB64 = Buffer.from(py, 'utf8').toString('base64');
    try {
        const w = await sh(execCommand, s.host, password, [
            'echo ' + pyB64 + ' | base64 -d > /tmp/.csc_setmodel.py',
            'python3 /tmp/.csc_setmodel.py ' + JSON.stringify(String(target)),
            'rc=$?',
            'rm -f /tmp/.csc_setmodel.py',
            'exit $rc',
        ].join('\n'), 60000);
        if (w.code !== 0) {
            st.state = 'failed';
            st.detail = describeFail(w);
            s.error = `切换默认模型失败：${st.detail}`;
            return;
        }
        const before = (w.output.match(/model_before=(.*)/) || [])[1] || '(未设置)';
        st.state = 'ok';
        st.detail = /model_unchanged=/.test(w.output)
            ? `模型已是 ${target}，未改动`
            : `模型 ${before} → ${target}（原文件已备份）`;
    } catch (e) {
        st.state = 'failed';
        st.detail = e.message || String(e);
        s.error = `切换默认模型失败：${st.detail}`;
    }
}

/** 给前端用的会话快照（不含密码等敏感信息）。 */
function snapshot(s) {
    return {
        id: s.id,
        host: s.host,
        done: s.done,
        error: s.error,
        login_url: s.loginUrl,
        login_state: s.loginState,
        // 重启日志尾部原文：识别不到链接时前端直接把原文摆出来，
        // 人从里面读链接（措辞随 csc 版本变，正则不可能穷举）
        login_log: s.loginState === 'pending' ? stripAnsi(s.loginLog || '') : '',
        manual_action: s.manual_action || '',
        models: s.models || [],
        current_model: s.currentModel || '',
        steps: s.steps.map(x => ({ id: x.id, title: x.title, state: x.state, detail: x.detail })),
    };
}

/** 模型目录文件：cs-bridge 启动/升级时由服务端下发。 */
const MODEL_CATALOG = '/root/.costrict/cs-bridge/codex/model-catalog.json';

/**
 * 读执行机上的可用模型清单。
 * 目录文件是 `{ models: [...] }`，每项的 slug 可作为 model 值。
 * 读不到（未安装 csc、文件不存在）返回 ok=false，由调用方决定如何提示。
 */
async function listModels({ host, password, execCommand }) {
    // python 脚本单独写，避免嵌套引号转义出错
    const py = [
        'import json,sys',
        'p=sys.argv[1]',
        'try:',
        '    d=json.load(open(p))',
        'except Exception:',
        '    print("__NO_CATALOG__"); sys.exit(0)',
        'ms=d.get("models") or []',
        'for m in ms:',
        '    k=m.get("slug") or m.get("id") or ""',
        '    if k: print(k)',
    ].join('\n');
    const pyB64 = Buffer.from(py, 'utf8').toString('base64');
    const script = [
        'F=' + MODEL_CATALOG,
        'if [ ! -f "$F" ]; then echo "__NO_CATALOG__"; exit 0; fi',
        'echo ' + pyB64 + ' | base64 -d > /tmp/.csc_models.py',
        'python3 /tmp/.csc_models.py "$F"',
        'rm -f /tmp/.csc_models.py',
    ].join('\n');
    const r = await sh(execCommand, host, password, script, 30000);
    if (r.code !== 0) return { ok: false, models: [], current: '' };
    const out = String(r.output || '');
    if (out.indexOf('__NO_CATALOG__') !== -1) return { ok: false, models: [], current: '' };
    const models = out.split('\n').map(x => x.trim()).filter(x => x && !x.startsWith('__'));
    // 读当前 model 也交给 python：JS→base64→bash 这条链上的引号转义太容易出错，
    // 前面用 sed / 参数展开都被不配对引号坑过。
    //
    // 取值的坑（都能让"当前模型"标不出来，因为取出的串不在候选清单里）：
    //   model = "GLM-5.2"   # 我的默认模型    ← 行尾注释会被一起吞掉
    //   model = 'GLM-5.2'                    ← 单引号
    //   model = GLM-5.2                      ← 裸值
    // 所以按 TOML 语义来：先切掉未加引号的 # 注释，再去引号，最后取并集校验。
    const curB64 = Buffer.from(READ_MODEL_PY, 'utf8').toString('base64');
    const cur = await sh(execCommand, host, password, [
        'F="$HOME/.codex/config.toml"',
        '[ -f "$F" ] || exit 0',
        'echo ' + curB64 + ' | base64 -d > /tmp/.csc_cur.py',
        'python3 /tmp/.csc_cur.py "$F"',
        'rm -f /tmp/.csc_cur.py',
    ].join('\n'), 20000);
    const current = String(cur.output || '').trim();
    return { ok: true, models, current };
}

/** current < latest 返回 true；任一未知返回 null。 */
function isVersionOutdated(current, latest) {
    if (!current || !latest) return null;
    const parts = v => String(v).split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
    const a = parts(current);
    const b = parts(latest);
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        if ((a[i] || 0) < (b[i] || 0)) return true;
        if ((a[i] || 0) > (b[i] || 0)) return false;
    }
    return false;
}

module.exports = {
    startInstall,
    getSession,
    snapshot,
    listModels,
    applyModel,
    isVersionOutdated,
    LATEST_ARTIFACT_CMD,
    extractLoginUrl, // 导出供单测
    PROFILE,         // 远端 shell 前置，导出供单测断言 PATH 覆盖
    READ_MODEL_PY,   // 读当前 model 的 python 源码，单测直接执行同一份
    CODEX_PERMISSIONS,        // 免审批/沙箱键值
    CODEX_PERMISSIONS_CHECK,  // probe：awk 判定是否已配置
    CODEX_PERMISSIONS_APPLY,  // run：shell+awk 落配置
    codexPermissionsCmd,      // 安装步骤与 gateway connect 后复核共用
    STEPS,
    RESTART_STEP,
    CONFIG_STEP,
    DEFAULT_MODEL,
};
