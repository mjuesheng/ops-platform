/**
 * session_residual.js — 检查/清理执行机上的“残留会话”
 *
 * 背景：会话列表来自 cs-bridge 的 session_bindings（released_at IS NULL）。
 * 如果会话文件（~/.codex/sessions/**\/rollout-*-<session_id>.jsonl）已经不在，
 * 但绑定还挂在 active，列表会永远显示它，而设备 DELETE 只会回
 * `codex: thread not found`，平台无法通过接口删除。
 *
 * 这里通过平台已存的 CSC 凭据 SSH 到执行机，做两件事：
 *   - scan：找出 active 绑定里没有会话文件的记录（只读）；
 *   - release：备份 bindings.db 后，把这些绑定标记为 released（不删文件、不删行）。
 *
 * 判定必须基于“文件不存在”，不能只看列表里缺 codex 元数据——codex 连接降级时
 * 所有会话都可能暂时缺元数据，按元数据清理会误伤正常会话。
 */
const logger = require('../utils/logger');
const log = logger.createLogger('ai');
const workspaceAgent = require('./workspace_agent');
const { execCommand } = require('../api_server/modules/ssh');

const REMOTE_BINDINGS_DB = '/root/.costrict/cs-bridge/session-bindings/bindings.db';
const REMOTE_BACKUP_DIR = '/root/.costrict/cs-bridge/session-bindings/backups';
const REMOTE_SESSION_ROOTS = ['/root/.codex/sessions', '/root/.codex/archived_sessions'];
const SSH_TIMEOUT_MS = 60000;
const MAX_CLEAN_IDS = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 远端脚本只接受固定参数（目录、会话 id），不拼接任何用户输入的 shell 片段；
 * 用 base64 传输避免引号问题。
 */
function buildRemoteScript({ mode, dirs, ids }) {
    const params = {
        mode,
        dirs: Array.from(new Set((dirs || []).map(d => String(d || '').trim()).filter(Boolean))),
        ids: Array.from(new Set((ids || []).filter(id => UUID_RE.test(String(id))))),
        bindings_db: REMOTE_BINDINGS_DB,
        backup_dir: REMOTE_BACKUP_DIR,
        session_roots: REMOTE_SESSION_ROOTS,
    };
    return `import json, os, re, sqlite3, sys, time

P = ${JSON.stringify(params)}
MODE = P['mode']
DIRS = set(P['dirs'])
REQ_IDS = set(P['ids'])
DB = P['bindings_db']
BACKUP_DIR = P['backup_dir']
UUID_RE = re.compile(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')

def fail(code, message):
    print('__RESIDUAL_JSON__' + json.dumps({'ok': False, 'code': code, 'message': message}, ensure_ascii=False))
    sys.exit(0)

rollout_ids = set()
rollout_files = 0
for root in P['session_roots']:
    if not os.path.isdir(root):
        continue
    for dirpath, _, filenames in os.walk(root):
        for name in filenames:
            if not (name.startswith('rollout-') and name.endswith('.jsonl')):
                continue
            rollout_files += 1
            m = UUID_RE.search(name)
            if m:
                rollout_ids.add(m.group(0).lower())

try:
    con = sqlite3.connect('file:' + DB + '?mode=ro', uri=True, timeout=5)
    rows = con.execute(
        'SELECT session_id, title, cwd, status, released_at, created_at, last_used_at '
        'FROM session_bindings WHERE released_at IS NULL').fetchall()
    con.close()
except Exception as exc:
    fail('DB_READ_FAILED', '读取会话绑定库失败：%s' % exc)

active = [r for r in rows if r[3] == 'active' and (r[2] or '') in DIRS]
if active and rollout_files == 0:
    fail('NO_ROLLOUTS', '执行机上一个会话文件都没找到，已中止，避免误判')

residual = [
    {'session_id': r[0], 'title': r[1] or '', 'cwd': r[2] or '',
     'created_at': r[5], 'last_used_at': r[6]}
    for r in active if r[0].lower() not in rollout_ids
]
if len(residual) > 10 and len(residual) * 2 > len(active):
    fail('TOO_MANY', '残留占比过高（%d/%d），已中止，请先人工确认会话目录' % (len(residual), len(active)))
residual_ids = [r['session_id'] for r in residual]

result = {
    'ok': True,
    'mode': MODE,
    'bindings': len(active),
    'rollout_files': rollout_files,
    'residual': residual,
    'released': [],
    'skipped': [],
    'backup': '',
}

if MODE == 'release' and not REQ_IDS:
    fail('BAD_IDS', 'release 模式必须指定要释放的会话 id')

if MODE == 'release' and residual:
    targets = [sid for sid in residual_ids if sid in REQ_IDS]
    if targets:
        os.makedirs(BACKUP_DIR, exist_ok=True)
        backup = os.path.join(BACKUP_DIR, 'bindings.db.' + time.strftime('%Y%m%d_%H%M%S'))
        try:
            src = sqlite3.connect(DB, timeout=5)
            dst = sqlite3.connect(backup)
            src.backup(dst)
            dst.close()
            src.close()
        except Exception as exc:
            fail('BACKUP_FAILED', '备份会话绑定库失败：%s' % exc)

        now_ms = int(time.time() * 1000)
        released = []
        try:
            con = sqlite3.connect(DB, timeout=5)
            con.execute('PRAGMA busy_timeout=5000')
            for sid in targets:
                cur = con.execute(
                    "UPDATE session_bindings SET status='released', released_at=? "
                    "WHERE session_id=? AND released_at IS NULL AND status='active'",
                    (now_ms, sid))
                if cur.rowcount:
                    released.append(sid)
                else:
                    result['skipped'].append(sid)
            con.commit()
            con.close()
        except Exception as exc:
            fail('DB_WRITE_FAILED', '更新会话绑定库失败：%s' % exc)
        result['backup'] = backup
        result['released'] = released

print('__RESIDUAL_JSON__' + json.dumps(result, ensure_ascii=False))
`;
}

function parseRemoteOutput(output) {
    const marker = '__RESIDUAL_JSON__';
    const line = String(output || '').split('\n').find(l => l.includes(marker));
    if (!line) return null;
    try {
        return JSON.parse(line.slice(line.indexOf(marker) + marker.length));
    } catch (err) {
        return null;
    }
}

/** 同一台执行机只跑一次，按 cloud_ip 聚合该用户的工作区目录。 */
function groupByExecutor(runtimes) {
    const groups = new Map();
    for (const rt of runtimes) {
        const ip = String(rt.cloud_ip || '').trim();
        const dir = String(rt.workspace_path || '').trim();
        if (!ip || !dir) continue;
        if (!groups.has(ip)) groups.set(ip, { cloud_ip: ip, dirs: new Set(), runtimes: [] });
        groups.get(ip).dirs.add(dir);
        groups.get(ip).runtimes.push(rt);
    }
    return Array.from(groups.values());
}

async function runRemote(cloudIp, password, script) {
    const b64 = Buffer.from(script, 'utf8').toString('base64');
    const r = await execCommand(cloudIp, 'root', password,
        `echo '${b64}' | base64 -d | python3 -`, 22, SSH_TIMEOUT_MS);
    const parsed = parseRemoteOutput(r.output);
    if (!parsed) {
        const detail = (r.error || r.output || '').slice(0, 300);
        throw Object.assign(new Error(`执行机 ${cloudIp} 检查失败：${detail || '无输出'}`),
            { code: 'SSH_FAILED' });
    }
    if (parsed.ok === false) {
        throw Object.assign(new Error(parsed.message || '执行机检查失败'),
            { code: parsed.code || 'REMOTE_FAILED' });
    }
    return parsed;
}

function runtimeOf(groupsRuntimes, cwd) {
    return groupsRuntimes.find(rt => String(rt.workspace_path || '') === cwd) || {};
}

/**
 * 检查当前用户所有已就绪工作区的残留会话（只读）。
 * 返回 { ok, data?, code?, message? }，路由据此给 412/502。
 */
async function scan(employeeId) {
    const runtimes = await workspaceAgent.listReadyRuntimes(employeeId);
    const groups = groupByExecutor(runtimes);
    if (!groups.length) {
        return { ok: false, code: 'NO_RUNTIME', message: '还没有已就绪的工作区' };
    }
    const cred = await workspaceAgent.getSshCredential(employeeId);
    if (!cred || !cred.password) {
        return {
            ok: false,
            code: 'NO_CREDENTIAL',
            message: '没有找到你的执行机登录信息，请先在设置页配置 CSC 信息',
        };
    }

    const data = { executors: [], residual: [], errors: [] };
    for (const group of groups) {
        try {
            const r = await runRemote(group.cloud_ip, cred.password,
                buildRemoteScript({ mode: 'scan', dirs: Array.from(group.dirs) }));
            const count = r.residual.length;
            data.executors.push({
                cloud_ip: group.cloud_ip,
                workspaces: Array.from(group.dirs),
                bindings: r.bindings,
                residual: count,
            });
            for (const item of r.residual) {
                const rt = runtimeOf(group.runtimes, item.cwd);
                data.residual.push({
                    workspace_agent_id: rt.workspace_agent_id,
                    workspace_name: rt.name || rt.workspace_name || '',
                    cloud_ip: group.cloud_ip,
                    daemon_id: rt.daemon_id || '',
                    session_id: item.session_id,
                    title: item.title || '',
                    created_at: item.created_at || null,
                    last_used_at: item.last_used_at || null,
                });
            }
        } catch (err) {
            log.error(`残留会话检查失败 cloud_ip=${group.cloud_ip} err=${err.message}`);
            data.errors.push({ cloud_ip: group.cloud_ip, message: err.message });
        }
    }
    return { ok: true, data };
}

/**
 * 清理指定残留会话的绑定：只把校验通过的 session_id 标为 released。
 * 清理前会在执行机上备份 bindings.db。
 */
async function clean(employeeId, sessionIds) {
    const ids = Array.from(new Set((sessionIds || []).map(String)));
    if (!ids.length || ids.length > MAX_CLEAN_IDS || ids.some(id => !UUID_RE.test(id))) {
        return { ok: false, code: 'BAD_IDS', message: `session_ids 必须为 1-${MAX_CLEAN_IDS} 个合法会话 id` };
    }
    const runtimes = await workspaceAgent.listReadyRuntimes(employeeId);
    const groups = groupByExecutor(runtimes);
    if (!groups.length) {
        return { ok: false, code: 'NO_RUNTIME', message: '还没有已就绪的工作区' };
    }
    const cred = await workspaceAgent.getSshCredential(employeeId);
    if (!cred || !cred.password) {
        return {
            ok: false,
            code: 'NO_CREDENTIAL',
            message: '没有找到你的执行机登录信息，请先在设置页配置 CSC 信息',
        };
    }

    const data = { released: [], backups: [], skipped: [], errors: [] };
    for (const group of groups) {
        try {
            const r = await runRemote(group.cloud_ip, cred.password,
                buildRemoteScript({ mode: 'release', dirs: Array.from(group.dirs), ids }));
            for (const sid of r.released) {
                data.released.push({ session_id: sid, cloud_ip: group.cloud_ip });
            }
            for (const sid of r.skipped) {
                data.skipped.push({ session_id: sid, cloud_ip: group.cloud_ip });
            }
            if (r.backup) data.backups.push({ cloud_ip: group.cloud_ip, path: r.backup });
        } catch (err) {
            log.error(`残留会话清理失败 cloud_ip=${group.cloud_ip} err=${err.message}`);
            data.errors.push({ cloud_ip: group.cloud_ip, message: err.message });
        }
    }
    return { ok: true, data };
}

module.exports = {
    scan,
    clean,
    // 测试用
    _internals: { buildRemoteScript, parseRemoteOutput, groupByExecutor, UUID_RE },
};
