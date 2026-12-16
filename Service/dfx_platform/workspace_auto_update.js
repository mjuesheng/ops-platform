/**
 * 工作区能力自动更新
 *
 * 平台按「我的执行机 + 工作区」的配置（ops_workspace_agent_runtime.auto_update_*）
 * 定时把模板能力组同步到执行机，等价于页面上的「更新能力到执行机」。
 *
 * 关键约束：
 *   * 只处理 init_status='ok' 且有 daemon 的运行时；
 *   * 同步范围是模板**全部**条目（页面上的标签筛选是浏览器偏好，后台读不到）；
 *   * 与调试模式互斥：执行机上有 .debug-branch.json 时本轮跳过，
 *     读不到调试状态也跳过 —— 宁可这轮不更新，也不覆盖正在调试的分支；
 *   * force 恒为 false，已是最新的技能由 skill_sync 自动跳过。
 *
 * 扫描器每 60s 找一次到期行；间隔在配置范围内由用户自己设置。
 */
const config = require('../../config');
const wa = require('./workspace_agent');
const skillSync = require('./skill_sync');
const skillDebug = require('./skill_debug');

let timer = null;
let running = false;
let log = console;
let dbPool = null;
let lastRun = null;

function schedule(delayMs, intervalMs) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
        timer = null;
        try {
            await runOnce();
        } catch (err) {
            log.warn(`[WORKSPACE-AUTO] 本轮执行异常：${err.message}`);
        }
        try {
            const next = config.loadWorkspaceAutoUpdateConfig();
            schedule(next.scan_interval_ms, next.scan_interval_ms);
        } catch (_) {
            schedule(intervalMs || 60 * 1000, intervalMs || 60 * 1000);
        }
    }, Math.max(0, delayMs));
    // 不阻止进程退出
    if (timer.unref) timer.unref();
}

function init(pool, loggerIn) {
    if (pool === null) {
        dbPool = null;
        stop();
        return;
    }
    if (pool && typeof pool.query === 'function') dbPool = pool;
    if (loggerIn) log = loggerIn;

    const cfg = config.loadWorkspaceAutoUpdateConfig();
    if (!cfg.enabled) {
        log.info('[WORKSPACE-AUTO] 自动更新已关闭（config/workspace_auto_update.yaml）');
        return;
    }
    if (timer) return;
    log.info(`[WORKSPACE-AUTO] 已启动：每 ${Math.round(cfg.scan_interval_ms / 1000)} 秒扫描，`
        + `单轮最多 ${cfg.max_runs_per_scan} 个运行时，`
        + `${cfg.startup_delay_ms ? `首次延迟 ${Math.round(cfg.startup_delay_ms / 60000)} 分钟` : '立即执行'}`);
    // 进程内同一时刻只可能有一次 runOnce。启动时还挂着 running 的行，一定是
    // 上个进程跑到一半被杀掉的；不清掉的话页面会一直显示“运行中”直到下个间隔。
    clearStaleRunning().catch(() => {}).then(() => {
        schedule(cfg.startup_delay_ms, cfg.scan_interval_ms);
    });
}

async function clearStaleRunning() {
    if (!dbPool) return;
    try {
        const [r] = await dbPool.query(
            `UPDATE ops_workspace_agent_runtime
                SET auto_update_last_status = 'failed',
                    auto_update_last_error = '服务重启，上次运行未完成；下一轮会自动重试',
                    auto_update_last_at = NULL
              WHERE auto_update_last_status = 'running'`);
        const n = (r && r.affectedRows) || 0;
        if (n) log.warn(`[WORKSPACE-AUTO] 清理 ${n} 条上次中断的运行状态`);
    } catch (e) {
        log.warn(`[WORKSPACE-AUTO] 清理中断状态失败：${e.message}`);
    }
}

function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
}

/**
 * 到期运行时：已开启、已就绪、有 daemon，且距上次尝试超过自己的间隔。
 * 从未跑过（last_at IS NULL）的排最前。
 */
async function listDue(limit) {
    if (!dbPool) return [];
    const n = Math.max(1, Math.floor(Number(limit) || 1));
    const [rows] = await dbPool.query(
        `SELECT r.*, t.name AS agent_name, t.skills_json, t.items_json
           FROM ops_workspace_agent_runtime r
           JOIN ops_workspace_agent t ON t.id = r.workspace_agent_id
          WHERE r.auto_update_enabled = 1
            AND r.init_status = 'ok'
            AND r.daemon_id IS NOT NULL
            AND (r.auto_update_last_at IS NULL
                 OR TIMESTAMPDIFF(HOUR, r.auto_update_last_at, NOW())
                    >= r.auto_update_interval_hours)
          ORDER BY r.auto_update_last_at IS NOT NULL, r.auto_update_last_at ASC
          LIMIT ?`,
        [n]);
    return rows;
}

async function markStarted(id) {
    await dbPool.query(
        `UPDATE ops_workspace_agent_runtime
            SET auto_update_last_at = NOW(),
                auto_update_last_status = 'running',
                auto_update_last_error = NULL
          WHERE id = ?`,
        [id]);
}

async function writeStatus(id, status, error) {
    try {
        await dbPool.query(
            `UPDATE ops_workspace_agent_runtime
                SET auto_update_last_status = ?, auto_update_last_error = ?
              WHERE id = ?`,
            [status, error ? String(error).slice(0, 1024) : null, id]);
    } catch (e) {
        log.warn(`[WORKSPACE-AUTO] 写状态失败 runtime=${id}: ${e.message}`);
    }
}

function syncErrorText(r) {
    const parts = [];
    // 逐条失败比一句概括更有用，放前面，避免被长错误信息截掉
    // 错误码之外把 stderr 一类的 detail 带上，否则“INSTALL_FAILED”只有一行，
    // 页面看不出是限流、命令不存在还是安装脚本自己报错。
    const failures = (r.failures || []).map(f => {
        const err = f.error || '失败';
        const detail = String(f.detail || '').trim();
        return detail && detail !== err
            ? `${f.slug}:${err}（${detail.slice(0, 300)}）`
            : `${f.slug}:${err}`;
    });
    if (failures.length) parts.push(failures.join('; '));
    if (r.error) parts.push(r.error);
    if (r.detail) parts.push(r.detail);
    return (parts.join(' — ') || 'SYNC_FAILED').slice(0, 1000);
}

/**
 * 同步范围来自「能力使用场景」这一份共享配置（运行时行里的 JSON 数组）。
 * NULL / 空数组 / 坏 JSON 一律按“全部”处理（与页面未选场景的语义一致）。
 */
function parseScopeTags(raw) {
    if (!raw) return [];
    try {
        const v = JSON.parse(raw);
        return Array.isArray(v)
            ? v.map(x => (typeof x === 'string' ? x.trim() : '')).filter(Boolean)
            : [];
    } catch (_) {
        return [];
    }
}

function debugBranchText(states) {
    return Object.entries(states || {})
        .map(([slug, st]) => `${slug}@${(st && st.branch) || '?'}`)
        .join(', ')
        .slice(0, 500);
}

async function runOne(row) {
    const out = {
        runtime_id: Number(row.id),
        employee_id: row.employee_id,
        workspace_agent_id: Number(row.workspace_agent_id),
        agent_name: row.agent_name || null,
        cloud_ip: row.cloud_ip || null,
        status: 'failed',
        installed: [],
        skipped: [],
        error: null,
    };
    try {
        await markStarted(row.id);
    } catch (e) {
        // 标记失败还继续跑，会在下一轮被同一行重复选中
        log.warn(`[WORKSPACE-AUTO] 标记开始失败 runtime=${row.id}: ${e.message}`);
        out.error = e.message;
        return out;
    }

    try {
        const allItems = wa.parseItems(row.skills_json, row.items_json);
        const scopeTags = parseScopeTags(row.scope_tags_json);
        // 与页面手动更新同一口径：未选场景 = 全部；选了 = 只同步命中场景的能力
        const items = wa.filterItemsByTags(allItems, scopeTags);
        out.scope_tags = scopeTags;
        if (!items.length) {
            await writeStatus(row.id, 'ok', null);
            out.status = 'ok';
            log.info(`[WORKSPACE-AUTO] runtime=${row.id} 同步范围为 0 项`
                + `（场景=${scopeTags.join(',') || '全部'}），跳过`);
            return out;
        }

        const cred = await wa.getSshCredential(row.employee_id);
        const cloudIp = row.cloud_ip || (cred && cred.cloud_ip);
        const password = cred && cred.password;
        out.cloud_ip = cloudIp || null;
        if (!cloudIp || !password) {
            out.status = 'skipped_no_credential';
            out.error = '没有可用的 SSH 凭据';
            await writeStatus(row.id, out.status, out.error);
            log.warn(`[WORKSPACE-AUTO] 跳过 runtime=${row.id} 无 SSH 凭据`);
            return out;
        }

        let debugState = null;
        try {
            debugState = await skillDebug.readDebugState(cloudIp, password, items);
        } catch (e) {
            out.status = 'skipped_debug_unknown';
            out.error = `无法确认调试状态：${e.message}`;
            await writeStatus(row.id, out.status, out.error);
            log.warn(`[WORKSPACE-AUTO] 跳过 runtime=${row.id} 读调试状态失败：${e.message}`);
            return out;
        }
        const states = (debugState && debugState.states) || {};
        if (Object.keys(states).length) {
            out.status = 'skipped_debug';
            out.error = `调试中：${debugBranchText(states)}`;
            await writeStatus(row.id, out.status, out.error);
            log.info(`[WORKSPACE-AUTO] 跳过 runtime=${row.id} ${out.error}`);
            return out;
        }

        const expected = await wa.expectedSkillVersions(items, row.employee_id);
        const r = await skillSync.syncSkills({
            cloudIp,
            password,
            items,
            expected,
            force: false,
            hubProvider: () => wa.hubContext(row.employee_id),
        });
        out.installed = (r.installed || []).slice();
        out.skipped = (r.skipped || []).slice();
        if (r.ok) {
            out.status = 'ok';
            await writeStatus(row.id, 'ok', null);
        } else {
            out.status = 'failed';
            out.error = syncErrorText(r);
            // 失败也记下部分成功，页面能看到装上了哪些
            await writeStatus(row.id, 'failed', out.error);
        }
        log.info(`[WORKSPACE-AUTO] runtime=${row.id} employee=${row.employee_id} `
            + `ws=${row.agent_name || row.workspace_agent_id} ip=${cloudIp} `
            + `scope=${scopeTags.join(',') || '全部'}(${items.length}/${allItems.length}) `
            + `status=${out.status} installed=${out.installed.length} skipped=${out.skipped.length}`
            + (r.ok ? '' : ` err=${r.error || ''}`));
        return out;
    } catch (e) {
        out.status = 'failed';
        out.error = String(e.message || e).slice(0, 1024);
        await writeStatus(row.id, 'failed', out.error);
        log.warn(`[WORKSPACE-AUTO] runtime=${row.id} 执行异常：${out.error}`);
        return out;
    }
}

/**
 * 跑一轮。全局 in-flight 防止上一轮还没跑完又被定时器拉起。
 * 单条失败不影响后面的运行时。
 */
async function runOnce() {
    if (running) return lastRun;
    running = true;
    const summary = {
        started_at: new Date().toISOString(),
        total: 0, ok: 0, failed: 0, skipped: 0,
        items: [],
    };
    try {
        const cfg = config.loadWorkspaceAutoUpdateConfig();
        const due = await listDue(cfg.max_runs_per_scan);
        summary.total = due.length;
        for (const row of due) {
            const r = await runOne(row);
            if (r.status === 'ok') summary.ok += 1;
            else if (r.status === 'failed') summary.failed += 1;
            else summary.skipped += 1;
            summary.items.push(r);
        }
    } catch (e) {
        summary.error = e.message;
        log.warn(`[WORKSPACE-AUTO] 本轮执行异常：${e.message}`);
    } finally {
        running = false;
        summary.finished_at = new Date().toISOString();
        lastRun = summary;
    }
    return summary;
}

module.exports = {
    init,
    stop,
    runOnce,
    listDue,
    getLastRun: () => lastRun,
    // 供测试和排查使用
    _internals: { syncErrorText, debugBranchText, parseScopeTags },
};
