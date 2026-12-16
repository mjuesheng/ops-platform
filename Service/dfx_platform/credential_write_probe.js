const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  normalizeHost, classify, describe, redact, writeAskpass, defaultRunGit, DEFAULT_TIMEOUT,
} = require('./credential_verify');

/**
 * 实测一份凭据对某仓库有没有写权限。
 *
 * 手段是 `git push --dry-run`：git 会走到服务端的权限检查（receive-pack
 * 的 ref 更新校验），但**不实际修改远端**——dry-run 在服务端只做许可判定，
 * 不写对象也不建引用。用它代替"让人勾个复选框"，是因为权限是客观事实，
 * 从来不该靠自我声明。
 *
 * 为什么不直接试 `git push`：那会真的在远端建一个临时分支，事后还得删，
 * 在别人的仓库里留下痕迹、还会触发 CI/通知。
 *
 * 前置：必须有一个本地提交（空提交即可），否则 push 会因"没有东西可推"
 * 而成功，等于什么都没验证。
 *
 * @param {Object} opts
 * @param {string} opts.host 主机（含协议）
 * @param {string} opts.secret token
 * @param {string} [opts.username] 默认 oauth2
 * @param {string} opts.repoPath 仓库路径，如 /group/repo（**必填**：
 *   没有具体仓库就无从判断写权限，主机根永远给不出答案）
 * @param {number} [opts.timeout]
 * @param {Function} [opts.runGit] 注入以便测试
 * @returns {Promise<{ok:boolean, can_write:boolean|null, code?:string, message:string}>}
 *   `can_write=null` 表示"这次无法判定"（比如缺仓库路径、网络不通），
 *   与"确定不可写"(false) 必须分开——把不确定当成只读会白白挡住可用的凭据。
 */
async function probeWrite(opts = {}) {
  const {
    host, secret, username = 'oauth2', repoPath = '', timeout = DEFAULT_TIMEOUT,
  } = opts;
  if (!host) return { ok: false, can_write: null, code: 'NO_HOST', message: '缺少主机地址' };
  if (!secret) return { ok: false, can_write: null, code: 'NO_SECRET', message: '缺少凭据内容' };
  const rp = String(repoPath || '').trim();
  if (!rp || rp === '/') {
    return {
      ok: false,
      can_write: null,
      code: 'NO_REPO',
      // 说清楚"这不是凭据的问题"：只填主机根的人看到"判不了"会以为 token 坏了
      message: '未判定写权限：只填了主机地址，没有具体仓库可试'
        + '（不是凭据问题；在备注里写 repo:<仓库地址> 即可实测）',
    };
  }
  const target = normalizeHost(host) + rp;

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credwrite-'));
  let askpass;
  try {
    askpass = writeAskpass(dir);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: false, can_write: null, code: 'IO', message: `无法准备探测环境：${e.message}` };
  }
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: askpass,
    GIT_ASKPASS_USER: username,
    GIT_ASKPASS_PASS: secret,
    GIT_CONFIG_NOSYSTEM: '',
    GIT_AUTHOR_NAME: 'credential-probe',
    GIT_AUTHOR_EMAIL: 'credential-probe@localhost',
    GIT_COMMITTER_NAME: 'credential-probe',
    GIT_COMMITTER_EMAIL: 'credential-probe@localhost',
  };
  const run = opts.runGit || defaultRunGit;
  try {
    // 在一个空仓库里造一个空提交：没有提交时 push 会"无事可做"而成功，
    // 那会被误读成"有写权限"。
    const init = await run(['init', '-q'], { env: { ...env }, cwd: dir, timeout });
    if (init.code !== 0) {
      return { ok: false, can_write: null, code: 'IO', message: '无法初始化探测仓库' };
    }
    const commit = await run(
      ['commit', '-q', '--allow-empty', '-m', 'permission probe'],
      { env: { ...env }, cwd: dir, timeout },
    );
    if (commit.code !== 0) {
      return { ok: false, can_write: null, code: 'IO', message: '无法创建探测提交' };
    }
    // 分支名带时间戳只是为了让日志可辨认；dry-run 不会真的创建它
    const ref = `refs/heads/credential-permission-probe`;
    const r = await run(['push', '--dry-run', '--porcelain', target, `HEAD:${ref}`],
      { env, cwd: dir, timeout });
    const stderr = redact(`${r.stdout || ''}\n${r.stderr || ''}`);
    if (r.code === 0) {
      return { ok: true, can_write: true, message: '实测可写（push --dry-run 通过）' };
    }
    const code = classify(stderr);
    // 只有明确的权限拒绝才是"不可写"；网络/认证/仓库不存在都属"判不了"
    if (code === 'FORBIDDEN' || /denied|deny|not allowed|protected branch/i.test(stderr)) {
      return {
        ok: true, can_write: false, code: 'FORBIDDEN',
        message: '实测不可写（无 push 权限或分支受保护）',
      };
    }
    return {
      ok: false,
      can_write: null,
      code,
      message: `写权限无法判定：${describe(stderr)}`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { probeWrite };
