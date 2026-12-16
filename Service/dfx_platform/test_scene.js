const { source } = require('./pipeline_product_scope');
/**
 * 测试场景 API 模块
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('test_scene');
const pipeline = require('./pipeline');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    return router;
}

async function sceneEnvironmentFilter(product) {
    if (!product) return value => (value || '').split(',').map(s => s.trim()).filter(Boolean);
    const [rows] = await pool.query('SELECT cluster_ip FROM env_info WHERE platform_product_code=?', [product]);
    const allowed = new Set(rows.map(row => row.cluster_ip));
    return value => (value || '').split(/[,\s]+/).map(s => s.trim()).filter(ip => allowed.has(ip));
}

// ==================== 场景管理 ====================

/**
 * 获取所有测试场景
 */
router.get('/api/test-scenes', async (req, res) => {
    try {
        const scopedEnvs = await sceneEnvironmentFilter(req.productCode);
        const [scenes] = await pool.query(`
            SELECT s.*,
                   (SELECT COUNT(*) FROM ${source(req.productCode, 'test_scene_pipeline', 'sp')} WHERE sp.scene_id = s.id) as pipeline_count
            FROM ${source(req.productCode, 'test_scene', 's')}
            ORDER BY s.sort ASC, s.id DESC
        `);

        // 获取每个场景的流水线详情
        for (const scene of scenes) {
            const [pipelines] = await pool.query(`
                SELECT sp.pipeline_id, sp.scene_id, p.id as pipeline_info_id, p.name, p.version, p.suite_type, p.status,
                       pc.is_active,
                       (SELECT COUNT(*) FROM ${source(req.productCode, 'case_failure', 'cf')} WHERE cf.pipeline_id = p.pipeline_id COLLATE utf8mb4_0900_ai_ci) as issue_count
                FROM ${source(req.productCode, 'test_scene_pipeline', 'sp')}
                JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON sp.pipeline_id = p.pipeline_id COLLATE utf8mb4_0900_ai_ci
                LEFT JOIN ${source(req.productCode, 'pipeline_config', 'pc')} ON pc.pipeline_id = p.pipeline_id COLLATE utf8mb4_0900_ai_ci
                WHERE sp.scene_id = ?
                ORDER BY p.name
            `, [scene.id]);
            scene.pipelines = pipelines;
            // env_ips 字段转成数组
            scene.env_ips = scopedEnvs(scene.env_ips);
        }

        res.json({ data: scenes });
    } catch (error) {
        log.error('[TestScene] 获取场景列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取测试场景执行统计（按场景聚合关联流水线最近 N 天的 pipeline_build 执行记录）
 * GET /api/test-scenes/execution-stats?days=30
 *
 * 返回：data = [
 *   {
 *     scene_id, scene_name, scene_icon, pipeline_count,
 *     stats: { total, pass, fail, running, pending, notRun, passRate },
 *     last_execution_time,
 *     pipelines: [
 *       { pipeline_id, name, status, last_execution_time,
 *         stats: { total, pass, fail, running, pending, notRun, passRate },
 *         recent_builds: [{ status, start_time, end_time, duration, build_url }] }
 *     ]
 *   }
 * ]
 */
router.get('/api/test-scenes/execution-stats', async (req, res) => {
    try {
        const days = parseInt(req.query.days, 10) || 30;
        const sinceDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

        // 1. 拉所有场景 + 关联流水线（pipeline_id, name）
        const scopedEnvs = await sceneEnvironmentFilter(req.productCode);
        const [scenes] = await pool.query(`
            SELECT s.id, s.name, s.icon, s.sort, s.env_ips,
                   (SELECT COUNT(*) FROM ${source(req.productCode, 'test_scene_pipeline', 'sp')} WHERE sp.scene_id = s.id) as pipeline_count
            FROM ${source(req.productCode, 'test_scene', 's')}
            ORDER BY s.sort ASC, s.id DESC
        `);

        const result = [];
        for (const scene of scenes) {
            const [pipelines] = await pool.query(`
                SELECT sp.pipeline_id, p.id as pipeline_info_id, p.name
                FROM ${source(req.productCode, 'test_scene_pipeline', 'sp')}
                JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON sp.pipeline_id = p.pipeline_id COLLATE utf8mb4_0900_ai_ci
                WHERE sp.scene_id = ?
                ORDER BY p.name
            `, [scene.id]);

            const sceneEnvs = scopedEnvs(scene.env_ips);

            if (pipelines.length === 0) {
                result.push({
                    scene_id: scene.id,
                    scene_name: scene.name,
                    scene_icon: scene.icon,
                    sort: scene.sort,
                    env_ips: sceneEnvs,
                    pipeline_count: 0,
                    stats: { total: 0, pass: 0, fail: 0, running: 0, pending: 0, notRun: 0, passRate: 0 },
                    last_execution_time: null,
                    pipelines: []
                });
                continue;
            }

            // 2. 拉每条流水线最近 N 天的 build 记录
            const pipelineIds = pipelines.map(p => p.pipeline_id);
            const placeholders = pipelineIds.map(() => '?').join(',');

            const [builds] = await pool.query(
                `SELECT pipeline_id, status, start_time, end_time, duration, build_url
                 FROM ${source(req.productCode, 'pipeline_build')}
                 WHERE pipeline_id IN (${placeholders})
                   AND (start_time >= ? OR start_time IS NULL)
                 ORDER BY pipeline_id, start_time DESC`,
                [...pipelineIds, sinceDate]
            );

            // 3. 按 pipeline_id 聚合
            const buildsByPipeline = {};
            for (const b of builds) {
                if (!buildsByPipeline[b.pipeline_id]) buildsByPipeline[b.pipeline_id] = [];
                buildsByPipeline[b.pipeline_id].push(b);
            }

            // 4. 计算每条流水线统计 + 场景总统计
            const sceneStats = { total: 0, pass: 0, fail: 0, running: 0, pending: 0, notRun: 0 };
            let sceneLastExec = null;

            const pipelineStats = pipelines.map(p => {
                const pBuilds = buildsByPipeline[p.pipeline_id] || [];
                const stats = { total: pBuilds.length, pass: 0, fail: 0, running: 0, pending: 0, notRun: 0 };
                for (const b of pBuilds) {
                    const s = (b.status || '').toLowerCase();
                    if (s === 'success' || s === 'completed') stats.pass++;
                    else if (s === 'failed' || s === 'failure' || s === 'fail' || s === 'breakoff') stats.fail++;
                    else if (s === 'running' || s === 'in_progress' || s === 'ongoing') stats.running++;
                    else if (s === 'pending' || s === 'queued' || s === 'preparing') stats.pending++;
                    else stats.notRun++;
                }
                stats.passRate = stats.total > 0 ? Math.round(stats.pass * 100 / stats.total) : 0;

                const lastBuild = pBuilds[0];
                const lastExecutionTime = lastBuild?.start_time || null;
                if (lastExecutionTime) {
                    if (!sceneLastExec || new Date(lastExecutionTime) > new Date(sceneLastExec)) {
                        sceneLastExec = lastExecutionTime;
                    }
                }

                sceneStats.total += stats.total;
                sceneStats.pass += stats.pass;
                sceneStats.fail += stats.fail;
                sceneStats.running += stats.running;
                sceneStats.pending += stats.pending;
                sceneStats.notRun += stats.notRun;

                return {
                    pipeline_id: p.pipeline_id,
                    name: p.name,
                    status: lastBuild?.status || null,
                    last_execution_time: lastExecutionTime,
                    stats,
                    recent_builds: pBuilds.slice(0, 20).map(b => ({
                        status: b.status,
                        start_time: b.start_time,
                        end_time: b.end_time,
                        duration: b.duration,
                        build_url: b.build_url
                    }))
                };
            });

            sceneStats.passRate = sceneStats.total > 0 ? Math.round(sceneStats.pass * 100 / sceneStats.total) : 0;

            result.push({
                scene_id: scene.id,
                scene_name: scene.name,
                scene_icon: scene.icon,
                sort: scene.sort,
                env_ips: sceneEnvs,
                pipeline_count: pipelines.length,
                stats: sceneStats,
                last_execution_time: sceneLastExec,
                pipelines: pipelineStats
            });
        }

        res.json({ data: result, days });
    } catch (error) {
        log.error('[TestScene] 获取场景执行统计失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取所有场景的定时任务摘要（envs + 周期文字）
 * GET /api/test-scenes/timed-tasks-summary
 *
 * 数据来源：pipeline_config.timed_tasks（本地表，已通过 syncTimedTasksToCrh 同步）
 * 服务端 60s 缓存，避免重复扫描。
 *
 * 返回：data = [
 *   { scene_id, envs: ["10.84.5.x","10.84.6.x",...], cycle_text: "每天 06:00 / 22:00", task_count: 24 }
 * ]
 */
const _timedTasksSummaryCache = { ts: 0, data: [] };
const TIMED_TASKS_SUMMARY_TTL_MS = 60 * 1000;

const WEEKDAY_MAP_CN = ['日', '一', '二', '三', '四', '五', '六'];

function formatSceneTimedTaskCycle(tasks) {
    if (!Array.isArray(tasks) || tasks.length === 0) return '';
    // 按 (days, type) 分组聚合时间
    const groups = new Map();
    for (const t of tasks) {
        const td = t.trigger_datetime || {};
        const days = (td.trigger_date || []).slice().sort((a, b) => a - b).join(',');
        const type = t.trigger_datetime_type || '';
        const time = td.trigger_time || '';
        const key = `${type}|${days}`;
        if (!groups.has(key)) groups.set(key, { type, days: td.trigger_date || [], times: new Set() });
        if (time) groups.get(key).times.add(time);
    }
    const parts = [];
    for (const [, g] of groups) {
        const times = [...g.times].sort();
        if (times.length === 0) continue;
        const timeStr = times.join(' / ');
        let daysText = '';
        if (g.type === 'week' && g.days.length > 0) {
            if (g.days.length === 7) {
                daysText = '每天';
            } else {
                daysText = g.days.slice().sort((a, b) => a - b).map(d => `周${WEEKDAY_MAP_CN[d]}`).join('');
            }
        } else if (g.type === 'day' || g.type === 'month') {
            daysText = '每天';
        } else {
            daysText = '';
        }
        parts.push(daysText ? `${daysText} ${timeStr}` : timeStr);
    }
    return parts.join(' / ');
}

router.get('/api/test-scenes/timed-tasks-summary', async (req, res) => {
    try {
        if (_timedTasksSummaryCache.product === (req.productCode || null) && Date.now() - _timedTasksSummaryCache.ts < TIMED_TASKS_SUMMARY_TTL_MS) {
            return res.json({ data: _timedTasksSummaryCache.data });
        }

        const scopedEnvs = await sceneEnvironmentFilter(req.productCode);
        const [scenes] = await pool.query(`
            SELECT s.id, s.env_ips
            FROM ${source(req.productCode, 'test_scene', 's')}
            ORDER BY s.sort ASC, s.id DESC
        `);

        const result = [];
        for (const scene of scenes) {
            const [pipelines] = await pool.query(`
                SELECT sp.pipeline_id
                FROM ${source(req.productCode, 'test_scene_pipeline', 'sp')}
                WHERE sp.scene_id = ?
            `, [scene.id]);

            const sceneEnvs = scopedEnvs(scene.env_ips);

            if (pipelines.length === 0) {
                result.push({ scene_id: scene.id, envs: sceneEnvs, cycle_text: '', task_count: 0 });
                continue;
            }

            const pipelineIds = pipelines.map(p => p.pipeline_id);
            // 查询失败不能吞成“0 个定时任务”：结果会被写进 60s 缓存当成业务结论，
            // 页面上就是“这个场景没有定时任务”，而真实原因是 DB 出错
            let timedRows;
            try {
                [timedRows] = await pool.query(
                    `SELECT pipeline_id, timed_tasks FROM ${source(req.productCode, 'pipeline_config')} WHERE pipeline_id IN (?)`,
                    [pipelineIds]
                );
            } catch (e) {
                log.error(`[TestScene] 查询定时任务失败 scene=${scene.id}: ${e.message}`);
                return res.status(500).json({ error: '查询定时任务失败' });
            }

            // 聚合该场景下所有流水线的 timed_tasks
            const allTasks = [];
            const envsSet = new Set(sceneEnvs);
            for (const tr of timedRows) {
                let tasks = tr.timed_tasks;
                if (typeof tasks === 'string') {
                    try { tasks = JSON.parse(tasks); } catch (e) { tasks = []; }
                }
                if (Array.isArray(tasks)) {
                    for (const t of tasks) {
                        allTasks.push(t);
                        // 从 variables.ENV_VERSION 收集环境 IP
                        const vars = t.variables || [];
                        const envVar = vars.find(v => v.name === 'ENV_VERSION');
                        if (envVar && envVar.value) {
                            if (req.productCode) scopedEnvs(envVar.value).forEach(ip => envsSet.add(ip));
                            else envsSet.add(envVar.value);
                        }
                    }
                }
            }

            const cycleText = formatSceneTimedTaskCycle(allTasks);
            result.push({
                scene_id: scene.id,
                envs: [...envsSet],
                cycle_text: cycleText,
                task_count: allTasks.length
            });
        }

        _timedTasksSummaryCache.ts = Date.now();
        _timedTasksSummaryCache.data = result;
        _timedTasksSummaryCache.product = req.productCode || null;
        res.json({ data: result });
    } catch (error) {
        log.error('[TestScene] 获取定时任务摘要失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 更新测试场景的环境列表（单独 PATCH，便于前端独立编辑）
 * PATCH /api/test-scenes/:id/env-ips
 * body: { env_ips: "198.51.100.67,198.51.100.56" }
 */
router.patch('/api/test-scenes/:id/env-ips', async (req, res) => {
    const { id } = req.params;
    const { env_ips } = req.body;
    if (env_ips === undefined || env_ips === null) {
        return res.status(400).json({ error: '缺少 env_ips 字段' });
    }
    try {
        await pool.query(`UPDATE test_scene SET env_ips = ?, update_time = NOW() WHERE id = ?`, [env_ips || '', id]);
        res.json({ success: true });
    } catch (error) {
        log.error('[TestScene] 更新场景环境列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 创建测试场景
 */
router.post('/api/test-scenes', async (req, res) => {
    const { name, icon, description, sort, env_ips } = req.body;

    if (!name) {
        return res.status(400).json({ error: '场景名称不能为空' });
    }

    try {
        const [result] = await pool.query(`
            INSERT INTO test_scene (name, icon, description, sort, env_ips, platform_product_code, create_time, update_time)
            VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())
        `, [name, icon || '🎯', description || '', sort || 0, env_ips || '', req.productCode || null]);

        res.json({ success: true, id: result.insertId });
    } catch (error) {
        log.error('[TestScene] 创建场景失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 更新测试场景
 */
router.put('/api/test-scenes/:id', async (req, res) => {
    const { id } = req.params;
    const { name, icon, description, sort, env_ips } = req.body;

    if (!name) {
        return res.status(400).json({ error: '场景名称不能为空' });
    }

    try {
        await pool.query(`
            UPDATE test_scene
            SET name = ?, icon = ?, description = ?, sort = ?, env_ips = ?, update_time = NOW()
            WHERE id = ?
        `, [name, icon || '🎯', description || '', sort || 0, env_ips || '', id]);

        res.json({ success: true });
    } catch (error) {
        log.error('[TestScene] 更新场景失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 删除测试场景
 */
router.delete('/api/test-scenes/:id', async (req, res) => {
    const { id } = req.params;

    try {
        // 先删除场景中的流水线关联
        await pool.query('DELETE FROM test_scene_pipeline WHERE scene_id = ?', [id]);
        // 删除场景
        await pool.query('DELETE FROM test_scene WHERE id = ?', [id]);

        res.json({ success: true });
    } catch (error) {
        log.error('[TestScene] 删除场景失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取单个场景详情
 */
router.get('/api/test-scenes/:id', async (req, res) => {
    const { id } = req.params;

    try {
        const scopedEnvs = await sceneEnvironmentFilter(req.productCode);
        const [scenes] = await pool.query(`SELECT * FROM ${source(req.productCode, 'test_scene')} WHERE id = ?`, [id]);
        if (scenes.length === 0) {
            return res.status(404).json({ error: '场景不存在' });
        }

        const scene = scenes[0];
        if (req.productCode) scene.env_ips = scopedEnvs(scene.env_ips).join(',');
        const [pipelines] = await pool.query(`
            SELECT sp.pipeline_id, sp.scene_id, p.id as pipeline_info_id, p.name, p.version, p.suite_type, p.status,
                   (SELECT COUNT(*) FROM ${source(req.productCode, 'case_failure', 'cf')} WHERE cf.pipeline_id = p.pipeline_id COLLATE utf8mb4_0900_ai_ci) as issue_count
            FROM ${source(req.productCode, 'test_scene_pipeline', 'sp')}
            JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON sp.pipeline_id = p.pipeline_id COLLATE utf8mb4_0900_ai_ci
            WHERE sp.scene_id = ?
            ORDER BY p.name
        `, [id]);
        scene.pipelines = pipelines;

        res.json({ data: scene });
    } catch (error) {
        log.error('[TestScene] 获取场景详情失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 场景级批量配置定时任务
 * POST /api/test-scenes/timed-tasks/batch
 *
 * 前端把场景内每条流水线构造好的 timed_tasks 一次性提交，后端用有界并发池
 * 并行同步到 CRH，返回每条流水线的执行结果（用户可看到单条成功/失败）。
 *
 * body: {
 *   items: [ { pipeline_info_id, timed_tasks: [...] } ],
 *   repo_url, repo_branch,
 * }
 * 返回: { results: { success: [{name, pipeline_id}], failed: [{name, error}] } }
 */
router.post('/api/test-scenes/timed-tasks/batch', async (req, res) => {
    try {
        const { items, repo_url, repo_branch } = req.body;
        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({ error: '请提供至少一条流水线的定时任务' });
        }

        const userIpdToken = req.headers['x-crh-token'] || '';
        const userAuth = req.headers['x-crh-auth'] || '';
        if (!userIpdToken || !userAuth) {
            return res.status(400).json({ error: '修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置' });
        }

        const results = { success: [], failed: [] };

        const pipelineConfig = require('../../config').loadPipelineConfig() || {};
        const concurrency = Math.max(1, parseInt(pipelineConfig.batch_edit_concurrency, 10) || 20);
        // 场景级定时任务 CRH save 并发过高会触发 CRH 千流接口并发拒绝（返回 code=-1 "调用千流CI接口失败"）。
        // 用更小的并发上限分散齐射压力：并发 6 对 18 条约 3 波，避免同秒 17 条同时打 CRH save。
        const sceneConcurrency = Math.min(6, concurrency, items.length);

        const isTransientCrhError = (error) => {
            if (!error) return false;
            const s = String(error);
            // 永久错误：流水线禁用/删除、无权限 —— 直接判定为非瞬态，不重试
            if (/流水线被禁用或被删除|流水线已禁用|没有权限|无权限|权限不足/.test(s)) return false;
            return /千流CI|千流|请稍后重试|保存失败|接口失败|timeout|超时|ETIMEDOUT|ECONNRESET/.test(s);
        };

        let cursor = 0;
        const workers = Array.from({ length: sceneConcurrency }, async (_, workerIdx) => {
            while (cursor < items.length) {
                const item = items[cursor++];
                const { pipeline_info_id, timed_tasks } = item || {};
                if (!pipeline_info_id) {
                    results.failed.push({ name: (item && item.name) || `#${cursor}`, error: '缺少 pipeline_info_id' });
                    continue;
                }
                // 每个 worker 错峰启动，避免并发池启动瞬间 6 条同时打 CRH 锁+save
                await new Promise(r => setTimeout(r, workerIdx * 80));

                // 瞬态错误退避重试（CRH 保存瞬时被并发拒绝，实际生效，重试能拿到成功响应）
                let r = { error: '未执行' };
                for (let attempt = 1; attempt <= 3; attempt++) {
                    r = await pipeline.syncPipelineTimedTasks(pipeline_info_id, Array.isArray(timed_tasks) ? timed_tasks : [], {
                        repoUrl: repo_url,
                        repoBranch: repo_branch,
                        userIpdToken,
                        userAuth
                    });
                    if (!r.error || !isTransientCrhError(r.error) || attempt === 3) break;
                    log.warn(`[TestScene] pipeline_info_id=${pipeline_info_id} 瞬态失败(${r.error})，第${attempt}次重试，${300 * attempt}ms后`);
                    await new Promise(res => setTimeout(res, 300 * attempt));
                }
                if (r.error) {
                    results.failed.push({ name: r.name, error: r.error });
                } else {
                    results.success.push({ name: r.name });
                }
            }
        });
        await Promise.all(workers);

        res.json({ results });
    } catch (error) {
        log.error('[TestScene] 场景级配置定时任务失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 场景流水线管理 ====================

/**
 * 添加流水线到场景
 */
router.post('/api/test-scenes/:id/pipelines', async (req, res) => {
    const { id } = req.params;
    const { pipeline_ids } = req.body;

    if (!pipeline_ids || !Array.isArray(pipeline_ids) || pipeline_ids.length === 0) {
        return res.status(400).json({ error: '请选择要添加的流水线' });
    }

    try {
        // 批量插入，包含 add_time
        const now = new Date();
        const values = pipeline_ids.map(pid => [id, pid, now]);
        await pool.query(`
            INSERT IGNORE INTO test_scene_pipeline (scene_id, pipeline_id, add_time)
            VALUES ?
        `, [values]);

        res.json({ success: true, added: pipeline_ids.length });
    } catch (error) {
        log.error('[TestScene] 添加流水线失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 从场景移除流水线
 */
router.delete('/api/test-scenes/:id/pipelines/:pipeline_id', async (req, res) => {
    const { id, pipeline_id } = req.params;

    try {
        await pool.query(`
            DELETE FROM test_scene_pipeline
            WHERE scene_id = ? AND pipeline_id = ?
        `, [id, pipeline_id]);

        res.json({ success: true });
    } catch (error) {
        log.error('[TestScene] 移除流水线失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 更新场景的所有流水线（替换）
 */
router.put('/api/test-scenes/:id/pipelines', async (req, res) => {
    const { id } = req.params;
    const { pipeline_ids } = req.body;

    if (!Array.isArray(pipeline_ids)) {
        return res.status(400).json({ error: 'pipeline_ids必须是数组' });
    }

    let conn = null;
    try {
        conn = await pool.getConnection();
        await conn.beginTransaction();

        // 删除场景的所有流水线
        await conn.query('DELETE FROM test_scene_pipeline WHERE scene_id = ?', [id]);

        // 批量插入新流水线
        if (pipeline_ids.length > 0) {
            const now = new Date();
            // 去重：test_scene_pipeline 有 uk_scene_pipeline(scene_id,pipeline_id)，
            // 重复 id 会触发 ER_DUP_ENTRY 并让整次保存失败
            const uniqIds = Array.from(new Set(pipeline_ids));
            const values = uniqIds.map(pid => [id, pid, now]);
            await conn.query(`
                INSERT INTO test_scene_pipeline (scene_id, pipeline_id, add_time)
                VALUES ?
            `, [values]);
        }

        await conn.commit();

        res.json({ success: true, count: pipeline_ids.length });
    } catch (error) {
        // 失败必须回滚并归还连接：原来 catch 里两者都没做，conn 永久泄漏、
        // 事务悬开，泄漏到连接池上限后全服务的 DB 调用会排队挂起
        if (conn) {
            try { await conn.rollback(); } catch (_) { /* ignore */ }
        }
        log.error('[TestScene] 更新流水线失败:', error.message);
        res.status(500).json({ error: error.message });
    } finally {
        if (conn) {
            try { conn.release(); } catch (_) { /* ignore */ }
        }
    }
});

module.exports = { init, router };