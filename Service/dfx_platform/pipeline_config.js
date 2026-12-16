const { source } = require('./pipeline_product_scope');
const tpProxy = require('./tp_proxy');
/**
 * 流水线配置管理模块
 * 提供流水线环境配置的增删改查和环境流水线聚合查询
 */

const express = require('express');
const router = express.Router();

const logger = require('../utils/logger');
const log = logger.createLogger('pipeline_config');
const { getCrhHeaders, crhRequest } = require('../utils/crh');
const hardwareDb = require('../export_service/hardware_db');

let pool = null;

// ==================== CRH平台请求 ====================

/**
 * 从CRH获取流水线编辑配置（获取编辑锁）
 */
async function fetchPipelineEditConfig(pipelineId) {
    const path = `/kong/ci_man/v1/tlx/pipeline/${pipelineId}/config?edit=true`;
    const result = await crhRequest('https://crh.sangfor.com', { path });

    if (result.status === 200 && result.data?.code === 200 && result.data?.success) {
        return result.data.data;
    }
    return null;
}

/**
 * 保存流水线配置到CRH
 */
async function savePipelineToCrh(pipelineConfig) {
    const data = {
        id: pipelineConfig.id,
        pipeline_config: pipelineConfig,
        save_type: 'save'
    };

    const result = await crhRequest('https://crh.sangfor.com', {
        path: '/kong/ci_man/v1/tlx/pipeline/save',
        method: 'POST',
        body: data,
        headers: getCrhHeaders()
    });

    if (result.status === 200 && result.data?.code === 200) {
        return { success: true, message: result.data.message };
    }
    return { success: false, message: result.data?.message || '保存失败' };
}

/**
 * 取消CRH编辑锁
 */
async function cancelPipelineEdit(pipelineId) {
    const data = {
        id: pipelineId,
        save_type: 'cancel'
    };
    await crhRequest('https://crh.sangfor.com', {
        path: '/kong/ci_man/v1/tlx/pipeline/save',
        method: 'POST',
        headers: getCrhHeaders(),
        body: data
    });
}

// ==================== 初始化 ====================

function init(dbPool) {
    pool = dbPool;
    return router;
}

// ==================== 流水线配置API ====================

/**
 * 获取流水线配置列表
 * GET /api/pipeline-configs
 */
router.get('/api/pipeline-configs', async (req, res) => {
    try {
        const { page = 1, limit = 20, version, catalog, pipeline_name, is_active } = req.query;
        const offset = (parseInt(page) - 1) * parseInt(limit);

        let whereClause = 'WHERE 1=1';
        const params = [];

        if (version) {
            whereClause += ' AND version = ?';
            params.push(version);
        }
        if (catalog) {
            whereClause += ' AND catalog = ?';
            params.push(catalog);
        }
        if (pipeline_name) {
            whereClause += ' AND pipeline_name LIKE ?';
            params.push(`%${pipeline_name}%`);
        }
        if (is_active !== undefined && is_active !== '') {
            whereClause += ' AND is_active = ?';
            params.push(parseInt(is_active));
        }

        const [rows] = await pool.query(
            `SELECT * FROM ${source(req.productCode, 'pipeline_config')} ${whereClause} ORDER BY update_time DESC LIMIT ? OFFSET ?`,
            [...params, parseInt(limit), offset]
        );

        const [countRows] = await pool.query(
            `SELECT COUNT(*) as total FROM ${source(req.productCode, 'pipeline_config')} ${whereClause}`,
            params
        );

        // 解析env_ips为数组
        const data = rows.map(row => ({
            ...row,
            env_ips: row.env_ips ? row.env_ips.split(',').filter(ip => ip.trim()) : []
        }));

        res.json({
            data: data,
            total: countRows[0].total,
            page: parseInt(page),
            limit: parseInt(limit)
        });
    } catch (error) {
        log.error('[流水线配置] 获取列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取单个流水线配置
 * GET /api/pipeline-configs/:id
 */
router.get('/api/pipeline-configs/:id', async (req, res, next) => {
    if (req.params.id === 'options') return next();
    try {
        const { id } = req.params;
        const [rows] = await pool.query(
            `SELECT * FROM ${source(req.productCode, 'pipeline_config')} WHERE id = ? OR pipeline_name = ?`,
            [parseInt(id) || 0, id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: '配置不存在' });
        }

        const row = rows[0];
        res.json({
            ...row,
            env_ips: row.env_ips ? row.env_ips.split(',').filter(ip => ip.trim()) : []
        });
    } catch (error) {
        log.error('[流水线配置] 获取详情失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 创建流水线配置
 * POST /api/pipeline-configs
 */
router.post('/api/pipeline-configs', async (req, res) => {
    try {
        const {
            pipeline_id, pipeline_num, pipeline_name, type, env_ips, catalog, description,
            ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
            cpu_type, module, tlx_tag, feature, env_version, concurrency, xdist, run_set, is_active
        } = req.body;

        if (!pipeline_name) {
            return res.status(400).json({ error: '流水线名称必填' });
        }

        const envIpsStr = (env_ips && Array.isArray(env_ips)) ? env_ips.join(',') : (env_ips || '');

        const [result] = await pool.query(
            `INSERT INTO pipeline_config
             (pipeline_id, pipeline_num, pipeline_name, type, env_ips, catalog, description,
              ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
              cpu_type, module, tlx_tag, feature, env_version, concurrency, xdist, run_set, is_active, sync_time)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
            [
                pipeline_id, pipeline_num, pipeline_name, type || 'official', envIpsStr, catalog, description,
                ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
                cpu_type || 'x86', module, tlx_tag, feature, env_version, concurrency, xdist, run_set, is_active ? 1 : 0
            ]
        );

        log.info(`[流水线配置] 创建成功: ${pipeline_name}`);
        res.json({ success: true, id: result.insertId });
    } catch (error) {
        log.error('[流水线配置] 创建失败:', error.message);
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: '流水线名称已存在' });
        }
        res.status(500).json({ error: error.message });
    }
});

/**
 * 更新流水线配置（本地DB + 同步CRH）
 * PUT /api/pipeline-configs/:id
 */
router.put('/api/pipeline-configs/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const {
            pipeline_id, pipeline_num, pipeline_name, type, env_ips, catalog, description,
            ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
            cpu_type, module, tlx_tag, feature, env_version, concurrency, xdist, run_set, is_active,
            sync_to_crh = true
        } = req.body;

        const envIpsStr = (env_ips && Array.isArray(env_ips)) ? env_ips.join(',') : (env_ips || '');

        // 1. 更新本地数据库
        const [result] = await pool.query(
            `UPDATE pipeline_config SET
             pipeline_id = ?, pipeline_num = ?, pipeline_name = ?, type = ?, env_ips = ?, catalog = ?, description = ?,
             ecloud_branch = ?, testclaw_branch = ?, epoch_branch = ?, tester = ?, path = ?, version = ?,
             cpu_type = ?, module = ?, tlx_tag = ?, feature = ?, env_version = ?, concurrency = ?,
             xdist = ?, run_set = ?, is_active = ?, sync_time = NOW()
             WHERE id = ?`,
            [
                pipeline_id, pipeline_num, pipeline_name, type, envIpsStr, catalog, description,
                ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
                cpu_type, module, tlx_tag, feature, env_version, concurrency, xdist, run_set, is_active ? 1 : 0, parseInt(id)
            ]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: '配置不存在' });
        }

        // 2. 同步到CRH（如果需要）
        if (sync_to_crh && pipeline_id) {
            log.info(`[流水线配置] 开始同步到CRH: pipeline_id=${pipeline_id}`);

            // 获取编辑锁
            const editConfig = await fetchPipelineEditConfig(pipeline_id);
            if (!editConfig) {
                await cancelPipelineEdit(pipeline_id);
                return res.status(400).json({ error: '无法获取CRH编辑锁，可能正在被其他人编辑' });
            }

            // 更新编辑配置
            if (pipeline_name) editConfig.name = pipeline_name;
            if (description) editConfig.desc = description;
            if (tester) editConfig.tester = tester;
            if (path) editConfig.path = path;
            if (catalog) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.catalog = catalog;
            }
            if (env_version) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.env_version = env_version;
            }
            if (ecloud_branch) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.ecloud_branch = ecloud_branch;
            }
            if (testclaw_branch) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.testclaw_branch = testclaw_branch;
            }
            if (epoch_branch) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.epoch_branch = epoch_branch;
            }
            if (concurrency !== undefined) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.concurrency = concurrency;
            }
            if (xdist !== undefined) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.xdist = xdist;
            }
            if (run_set) {
                editConfig.build_info = editConfig.build_info || {};
                editConfig.build_info.run_set = run_set;
            }

            // 保存到CRH
            const saveResult = await savePipelineToCrh(editConfig);
            if (!saveResult.success) {
                await cancelPipelineEdit(pipeline_id);
                return res.status(500).json({ error: `CRH保存失败: ${saveResult.message}` });
            }

            log.info(`[流水线配置] CRH同步成功: pipeline_id=${pipeline_id}`);
        }

        log.info(`[流水线配置] 更新成功: ID=${id}`);
        res.json({ success: true });
    } catch (error) {
        log.error('[流水线配置] 更新失败:', error.message);
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: '流水线名称已存在' });
        }
        res.status(500).json({ error: error.message });
    }
});

/**
 * 删除流水线配置
 * DELETE /api/pipeline-configs/:id
 */
router.delete('/api/pipeline-configs/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const [result] = await pool.query('DELETE FROM pipeline_config WHERE id = ?', [parseInt(id)]);

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: '配置不存在' });
        }

        log.info(`[流水线配置] 删除成功: ID=${id}`);
        res.json({ success: true });
    } catch (error) {
        log.error('[流水线配置] 删除失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 批量导入流水线配置
 * POST /api/pipeline-configs/batch
 */
router.post('/api/pipeline-configs/batch', async (req, res) => {
    try {
        const { configs, mode = 'merge' } = req.body; // mode: merge(合并), replace(替换)

        if (!configs || !Array.isArray(configs)) {
            return res.status(400).json({ error: '配置数据格式错误' });
        }

        let successCount = 0;
        let failedCount = 0;
        const errors = [];

        for (const config of configs) {
            let connection;
            try {
                const {
                    name, pipeline_id, pipeline_num, type, env_version, catalog, description,
                    ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
                    cpu_type, module, tlx_tag, feature, concurrency, xdist, run_set
                } = config;
                if (!name) {
                    failedCount++;
                    errors.push({ name: '未知', error: '流水线名称必填' });
                    continue;
                }

                const envIpsStr = Array.isArray(env_version) ? env_version.join(',') : (env_version || '');

                if (mode === 'replace' && req.productCode) {
                    connection = await pool.getConnection();
                    await connection.beginTransaction();
                }
                const db = connection || pool;
                if (mode === 'replace') {
                    const deletion = connection
                        ? `DELETE c FROM pipeline_config c JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON p.pipeline_id=c.pipeline_id WHERE c.pipeline_name=?`
                        : 'DELETE FROM pipeline_config WHERE pipeline_name = ?';
                    await db.query(deletion, [name]);
                }

                // 检查是否存在
                const [existing] = await db.query(
                    `SELECT id, env_ips FROM ${source(req.productCode, 'pipeline_config')} WHERE pipeline_name = ?`,
                    [name]
                );

                if (existing.length > 0 && mode === 'merge') {
                    // 合并模式：合并环境IP，更新其他字段
                    const existingIps = existing[0].env_ips ? existing[0].env_ips.split(',').filter(ip => ip.trim()) : [];
                    const newIps = envIpsStr.split(',').filter(ip => ip.trim());
                    const mergedIps = [...new Set([...existingIps, ...newIps])];

                    await db.query(
                        `UPDATE pipeline_config SET
                         env_ips = ?, pipeline_id = ?, pipeline_num = ?, catalog = ?, description = ?,
                         ecloud_branch = ?, testclaw_branch = ?, epoch_branch = ?, tester = ?, path = ?, version = ?,
                         cpu_type = ?, module = ?, tlx_tag = ?, feature = ?, concurrency = ?, xdist = ?, run_set = ?,
                         sync_time = NOW()
                        WHERE id = ?`,
                        [
                            mergedIps.join(','), pipeline_id, pipeline_num, catalog, description,
                            ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
                            cpu_type, module, tlx_tag, feature, concurrency, xdist, run_set,
                            existing[0].id
                        ]
                    );
                } else {
                    // 新插入
                    await db.query(
                        `INSERT INTO pipeline_config
                         (pipeline_name, pipeline_id, pipeline_num, type, env_ips, catalog, description,
                          ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
                          cpu_type, module, tlx_tag, feature, concurrency, xdist, run_set, sync_time)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
                        [
                            name, pipeline_id, pipeline_num, type || 'official', envIpsStr, catalog, description,
                            ecloud_branch, testclaw_branch, epoch_branch, tester, path, version,
                            cpu_type || 'x86', module, tlx_tag, feature, concurrency, xdist, run_set
                        ]
                    );
                }

                if (connection) await connection.commit();
                successCount++;
            } catch (e) {
                if (connection) await connection.rollback();
                failedCount++;
                errors.push({ name: config.name, error: e.message });
            } finally {
                if (connection) connection.release();
            }
        }

        log.info(`[流水线配置] 批量导入: 成功=${successCount}, 失败=${failedCount}`);
        res.json({ success: true, successCount, failedCount, errors });
    } catch (error) {
        log.error('[流水线配置] 批量导入失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 环境流水线聚合API ====================

// ==================== 环境流水线视图API ====================

// 需要导入hardware_db和ops_db的pool
let hardwarePool = null;
let opsPool = null;

function setHardwarePool(hwPool) {
    hardwarePool = hwPool;
}

function setOpsPool(opsDbPool) {
    opsPool = opsDbPool;
}

/**
 * 获取环境流水线视图列表
 * GET /api/env-pipelines
 * 只展示已导入的环境（env_info表），整合hardware_db和流水线配置
 */
router.get('/api/env-pipelines', async (req, res) => {
    try {
        const { page = 1, limit = 50, env_ip, status, purpose, search } = req.query;

        // 1. 从ops_db.env_info获取已导入的环境列表
        let envInfoQuery = `SELECT cluster_ip FROM ${source(req.productCode, 'env_info')} WHERE 1=1`;
        const envInfoParams = [];

        if (env_ip) {
            envInfoQuery += ' AND cluster_ip LIKE ?';
            envInfoParams.push(`%${env_ip}%`);
        }
        if (search) {
            envInfoQuery += ' AND (cluster_ip LIKE ? OR remark LIKE ?)';
            envInfoParams.push(`%${search}%`, `%${search}%`);
        }

        const [envInfoRows] = opsPool ? await opsPool.query(envInfoQuery, envInfoParams) : [[]];
        const importedIps = envInfoRows.map(r => r.cluster_ip);

        if (importedIps.length === 0) {
            return res.json({ data: [], total: 0, page: 1, limit: parseInt(limit) });
        }

        // 2. 从hardware_db获取这些环境的详细信息（对齐 /api/envs 数据源）
        // 通过封装层 getBatchClusterFullInfo 一次性返回所有字段，purpose/status 在 JS 层过滤
        const clusterFullMap = hardwarePool ? await hardwareDb.getBatchClusterFullInfo(importedIps) : new Map();

        // 应用过滤条件（原 SQL WHERE 子句改为 JS 端过滤）
        const filteredIps = [];
        for (const [ip, info] of clusterFullMap) {
            if (purpose && !(info.purpose || '').includes(purpose)) continue;
            if (status && info.cluster_status !== status) continue;
            filteredIps.push(ip);
        }
        const hwMap = {};
        for (const ip of filteredIps) {
            hwMap[ip] = clusterFullMap.get(ip);
        }

        // 3. 批量获取 product_version（从 node/vnode 表，和 /api/envs 一致）
        const versionMap = new Map();
        try {
            const versionMapResult = hardwarePool ? await hardwareDb.getBatchEnvVersion(filteredIps) : new Map();
            for (const [ip, ver] of versionMapResult) {
                versionMap.set(ip, ver);
            }
        } catch (e) {
            log.warn('[环境流水线视图] 获取版本失败:', e.message);
        }

        // 4. 从pipeline_config获取流水线配置
        // 关联环境的数据源（按优先级）：
        //   1) pipeline_config.timed_tasks JSON 里每个定时任务的 variables.ENV_VERSION.value
        //      （这才是流水线在 CRH 上真正配置的执行环境）
        //   2) 当定时任务未指定 ENV_VERSION 时，回退到 pipeline_config.env_version 字段
        //      （流水线自身的环境字段，可能是单个 IP、空格分隔的 IP 列表，或带前缀别名如 stability_198.51.100.49）
        // 不过滤 is_active：关联总数含禁用流水线，前端展示「启用数/关联总数」让用户区分
        const [pipelineRows] = await pool.query(
            `SELECT pipeline_name, timed_tasks, env_version, catalog, version, is_active FROM ${source(req.productCode, 'pipeline_config')}`
        );

 // key: `${name}||${env_ip}` -> [{status, start_time}, ...]
        const pipelineBuildsByName = new Map(); // key: name -> [{status, start_time}, ...]
        try {
            const [buildRows] = await pool.query(
                `SELECT p.name AS name, b.status AS status, b.start_time AS start_time
                 FROM ${source(req.productCode, 'pipeline_build', 'b')}
                 JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON p.pipeline_id = b.pipeline_id
                 WHERE b.start_time IS NOT NULL
                   AND b.start_time >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)
                 ORDER BY b.start_time DESC`
            );
            for (const r of buildRows) {
                // 解析 pipeline_config.env_version 是另一张表，这里先按 name 索引，
                // 后面在主循环里再用 pipeline_config.env_version 拆出每个 env_ip
                if (!pipelineBuildsByName.has(r.name)) {
                    pipelineBuildsByName.set(r.name, []);
                }
                pipelineBuildsByName.get(r.name).push({
                    status: r.status,        // pipeline_build.status: success / fail / ongoing / breakoff / preparing / NULL
                    last_execution_time: r.start_time
                });
            }
        } catch (e) {
            log.warn('[环境流水线视图] 获取pipeline_build执行记录失败:', e.message);
        }

        // 5. 构建环境→流水线映射
        const envPipelineMap = {};

        // 初始化环境列表。
        // 带 purpose/status 筛选时必须只遍历筛选结果（filteredIps），否则被筛掉的环境
        // 仍会以 status='unknown'、version='-'、purpose='' 出现在返回列表里（筛选形同虚设，
        // 还会把「筛选后的历史/静态数据」混进结果集）。
        // 不带筛选时仍用 importedIps 全量——filteredIps 源自硬件库，env_info 有而硬件库
        // 没有的环境只在全量兜底里出现，不能因此消失。
        const visibleIps = (purpose || status) ? filteredIps : importedIps;
        for (const ip of visibleIps) {
            const hw = hwMap[ip] || {};
            envPipelineMap[ip] = {
                env_ip: ip,
                env_type: hw.group_info || '-',
                version: versionMap.get(ip) || '-',
                status: hw.cluster_status || 'unknown',
                purpose: hw.purpose || '',
                remark: hw.remark || '',
                product: hw.product || '-',
                user_info: hw.user_info || '',
                catalogs: [],       // 按分类分组的流水线
                pipelines: [],     // 扁平流水线列表
                pipeline_count: 0
            };
        }

        // 填充流水线信息
        // 关联环境的数据源（按用户说明的语义）：
        //   - pipeline_config.env_version 是流水线的全局执行环境：触发流水线就会用这个环境
        //     空格分隔多个 → 多个环境同时执行
        //   - 当定时任务里配置了 variables.ENV_VERSION 时，该任务优先用 ENV_VERSION
        //     即 ENV_VERSION 覆盖 pipeline.env_version，不是合并
        //   - 没有定时任务的 pipeline：直接用 env_version
        // 因此正确语义是"按任务级别合并"：
        //   对每个定时任务，环境 = 该任务的 ENV_VERSION（有就用），否则 = pipeline.env_version
        //   然后把所有任务的环境合并去重 → 即该 pipeline 关联的全部环境
        //   没有 timed_tasks 的 pipeline：环境 = env_version
        const ipRegex = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
        // 拆分"IP 列表 / 别名列表"字符串，按空格/逗号分隔
        function splitEnvList(raw) {
            if (!raw) return [];
            return String(raw).split(/[,\s]+/).map(s => s.trim()).filter(Boolean);
        }
        // 解析 timed_tasks JSON 为任务数组
        function parseTimedTasks(timedTasksRaw) {
            if (!timedTasksRaw) return [];
            let arr;
            if (typeof timedTasksRaw === 'string') {
                try { arr = JSON.parse(timedTasksRaw); } catch (e) { return []; }
            } else if (Array.isArray(timedTasksRaw)) {
                arr = timedTasksRaw;
            } else {
                return [];
            }
            return Array.isArray(arr) ? arr : [];
        }
        // 提取单个任务的 ENV_VERSION 值（合并所有 variables 里 name=ENV_VERSION 的项）
        function extractTaskEnvs(task) {
            const envs = new Set();
            const vars = task?.variables || [];
            for (const v of vars) {
                if (v?.name === 'ENV_VERSION' && v?.value) {
                    splitEnvList(v.value).forEach(s => envs.add(s));
                }
            }
            return Array.from(envs);
        }
        // 从 pipeline.env_version 字段提取（空格/逗号分隔，可能含别名前缀如 stability_198.51.100.49）
        function extractPipelineGlobalEnvs(envVersionRaw) {
            return splitEnvList(envVersionRaw);
        }

        for (const row of pipelineRows) {
            // 全局执行环境（pipeline_config.env_version）
            const globalEnvs = extractPipelineGlobalEnvs(row.env_version);
            const tasks = parseTimedTasks(row.timed_tasks);

            // 按任务级别合并：每个任务有自己的 ENV_VERSION 就用，否则继承全局 env_version
            // 没有 timed_tasks 的 pipeline 直接用全局
            const allEnvs = new Set();
            if (tasks.length === 0) {
                globalEnvs.forEach(s => allEnvs.add(s));
            } else {
                tasks.forEach(task => {
                    const taskEnvs = extractTaskEnvs(task);
                    if (taskEnvs.length > 0) {
                        taskEnvs.forEach(s => allEnvs.add(s));
                    } else {
                        // 该任务未指定 ENV_VERSION → 用 pipeline 的全局 env_version
                        globalEnvs.forEach(s => allEnvs.add(s));
                    }
                });
            }

            // 只取合法 IPv4（别名暂时无法关联到具体 IP，跳过）
            const ips = new Set([...allEnvs].filter(s => ipRegex.test(s)));

            for (const ip of ips) {
                if (!envPipelineMap[ip]) continue; // 只显示已导入的环境

                // 添加流水线（去重）
                if (!envPipelineMap[ip].pipelines.find(p => p.name === row.pipeline_name)) {
                    // pipeline_build 没有 env_ip 字段，无法按 (name, env_ip) 精确匹配
                    // 因此按 name 维度共享该流水线最近 30 天的全部 build 记录
                    const builds = pipelineBuildsByName.get(row.pipeline_name) || [];
                    const latest = builds[0] || {};  // builds 已按 start_time DESC 排好
                    const pipeline = {
                        name: row.pipeline_name,
                        catalog: row.catalog,
                        version: row.version,
                        is_active: row.is_active === 1 || row.is_active === true,
                        status: latest.status || null,
                        last_execution_time: latest.last_execution_time || null,
                        recent_builds: builds  // 全量，前端按 today/yesterday/7days 切片并打点
                    };
                    envPipelineMap[ip].pipelines.push(pipeline);
                    envPipelineMap[ip].pipeline_count++;

                    // 按分类分组
                    const cat = row.catalog || '未分类';
                    let catGroup = envPipelineMap[ip].catalogs.find(c => c.name === cat);
                    if (!catGroup) {
                        catGroup = { name: cat, pipelines: [] };
                        envPipelineMap[ip].catalogs.push(catGroup);
                    }
                    catGroup.pipelines.push(pipeline);
                }
            }
        }

        // 5. 排序：空闲优先，然后按IP排序
        let envList = Object.values(envPipelineMap);
        envList.sort((a, b) => {
            if (a.status === 'idle' && b.status !== 'idle') return -1;
            if (a.status !== 'idle' && b.status === 'idle') return 1;
            return a.env_ip.localeCompare(b.env_ip);
        });

        const total = envList.length;
        const offset = (parseInt(page) - 1) * parseInt(limit);
        const pageData = envList.slice(offset, offset + parseInt(limit));

        res.json({
            data: pageData,
            total,
            page: parseInt(page),
            limit: parseInt(limit)
        });
    } catch (error) {
        log.error('[环境流水线视图] 获取列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取环境详情（包含执行历史）
 * GET /api/env-pipelines/:env_ip
 * 只返回已导入的环境
 */
router.get('/api/env-pipelines/:env_ip', async (req, res) => {
    try {
        const { env_ip } = req.params;

        // 0. 检查环境是否已导入
        const [envInfoRows] = opsPool ? await opsPool.query(
            `SELECT cluster_ip FROM ${source(req.productCode, 'env_info')} WHERE cluster_ip = ?`,
            [env_ip]
        ) : [[]];

        if (envInfoRows.length === 0) {
            return res.status(404).json({ error: '该环境未导入' });
        }

        // 1. 获取环境基础信息（通过封装层）
        const fullInfo = hardwarePool ? await hardwareDb.getClusterFullInfo(env_ip) : null;
        const envInfo = fullInfo || { cluster_ip: env_ip };

        // 2. 获取关联的流水线（按分类）
        const [pipelineRows] = await pool.query(
            `SELECT pipeline_name, env_ips, catalog, version, is_active, ecloud_branch, testclaw_branch, tester
             FROM ${source(req.productCode, 'pipeline_config')} WHERE is_active = 1 AND env_ips LIKE ?`,
            [`%${env_ip}%`]
        );

        // 过滤出真正包含该IP的流水线
        const pipelines = pipelineRows.filter(p => {
            const ips = p.env_ips ? p.env_ips.split(',').map(i => i.trim()) : [];
            return ips.includes(env_ip);
        });

        // 按分类分组
        const catalogs = {};
        for (const p of pipelines) {
            const cat = p.catalog || '未分类';
            if (!catalogs[cat]) catalogs[cat] = [];
            catalogs[cat].push({
                name: p.pipeline_name,
                version: p.version,
                ecloud_branch: p.ecloud_branch,
                testclaw_branch: p.testclaw_branch,
                tester: p.tester
            });
        }

        // 3. 获取最近执行记录（从case_result）
        const [historyRows] = await pool.query(
            `SELECT cr.*, p.name as pipeline_name, p.catalog
             FROM ${source(req.productCode, 'case_result', 'cr')}
             JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cr.pipeline_id = p.pipeline_id
             WHERE cr.env_info = ?
             ORDER BY cr.end_time DESC
             LIMIT 20`,
            [env_ip]
        );

        res.json({
            env_ip,
            status: envInfo.cluster_status,
            purpose: envInfo.purpose,
            remark: envInfo.remark,
            product: envInfo.product,
            user_info: envInfo.user_info,
            catalogs,
            pipelines: pipelines.map(p => ({
                name: p.pipeline_name,
                catalog: p.catalog,
                version: p.version
            })),
            pipeline_count: pipelines.length,
            execution_history: historyRows.map(h => ({
                pipeline_name: h.pipeline_name,
                case_name: h.real_case_name,
                status: h.status,
                end_time: h.end_time,
                build_url: h.build_url
            }))
        });
    } catch (error) {
        log.error('[环境流水线视图] 获取详情失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 更新环境标签/备注
 * PUT /api/env-pipelines/:env_ip
 * 只允许更新已导入的环境
 */
router.put('/api/env-pipelines/:env_ip', async (req, res) => {
    try {
        const { env_ip } = req.params;
        const { purpose, remark, user_info } = req.body;

        // 检查环境是否已导入
        const [envInfoRows] = opsPool ? await opsPool.query(
            `SELECT cluster_ip FROM ${source(req.productCode, 'env_info')} WHERE cluster_ip = ?`,
            [env_ip]
        ) : [[]];

        if (envInfoRows.length === 0) {
            return res.status(404).json({ error: '该环境未导入，无法更新' });
        }

        if (hardwarePool) {
            const updates = [];
            const params = [];

            if (purpose !== undefined) {
                updates.push('purpose = ?');
                params.push(purpose);
            }
            if (remark !== undefined) {
                updates.push('remark = ?');
                params.push(remark);
            }
            if (user_info !== undefined) {
                updates.push('user_info = ?');
                params.push(user_info);
            }

            if (updates.length > 0) {
                params.push(env_ip);
                await hardwarePool.query(
                    `UPDATE cluster SET ${updates.join(', ')} WHERE cluster_ip = ?`,
                    params
                );
            }
        }

        res.json({ success: true });
    } catch (error) {
        log.error('[环境流水线视图] 更新失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取筛选选项（版本、分类）
 * GET /api/pipeline-configs/options
 */
router.get('/api/pipeline-configs/options', async (req, res) => {
    try {
        const [versions] = await pool.query(
            `SELECT DISTINCT version FROM ${source(req.productCode, 'pipeline_config')} WHERE version IS NOT NULL ORDER BY version`
        );
        const [catalogs] = await pool.query(
            `SELECT DISTINCT catalog FROM ${source(req.productCode, 'pipeline_config')} WHERE catalog IS NOT NULL ORDER BY catalog`
        );

        res.json({
            versions: versions.map(v => v.version),
            catalogs: catalogs.map(c => c.catalog)
        });
    } catch (error) {
        log.error('[流水线配置] 获取选项失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 批量环境管理API ====================

/**
 * 批量添加/移除环境IP
 * POST /api/pipeline-configs/batch-env
 * body: { action: 'add'|'remove'|'overwrite', env_ips: ['ip1','ip2'], pipeline_ids: ['id1','id2'] }
 *   - add: 在原环境基础上追加（去重）
 *   - remove: 从原环境中删除指定的 IP
 *   - overwrite: 直接覆盖原环境（env_ips 为空数组时即清空所有环境）
 */
router.post('/api/pipeline-configs/batch-env', async (req, res) => {
    try {
        const { action, env_ips, pipeline_ids } = req.body;

        if (!['add', 'remove', 'overwrite'].includes(action)) {
            return res.status(400).json({ error: 'action必须是add/remove/overwrite' });
        }
        // overwrite 允许空数组（用于清空）；add/remove 必须有 IP
        if (!Array.isArray(env_ips) || (env_ips.length === 0 && action !== 'overwrite')) {
            return res.status(400).json({ error: 'env_ips参数必填' });
        }

        let targetIds = pipeline_ids;
        // 如果没有指定pipeline_ids，则处理所有流水线
        if (!targetIds || !Array.isArray(targetIds)) {
            const [allPipelines] = await pool.query(`SELECT id FROM ${source(req.productCode, 'pipeline_config')} WHERE is_active = 1`);
            targetIds = allPipelines.map(p => p.id);
        }

        let successCount = 0;
        let failedCount = 0;
        const errors = [];

        for (const id of targetIds) {
            try {
                const [rows] = await pool.query(`SELECT env_ips FROM ${source(req.productCode, 'pipeline_config')} WHERE id = ?`, [parseInt(id)]);
                if (rows.length === 0) {
                    failedCount++;
                    errors.push({ id, error: '配置不存在' });
                    continue;
                }

                const currentIps = rows[0].env_ips
                    ? rows[0].env_ips.split(',').filter(ip => ip.trim())
                    : [];

                let newIps;
                if (action === 'add') {
                    // 合并环境IP（去重）
                    newIps = [...new Set([...currentIps, ...env_ips])];
                } else if (action === 'remove') {
                    // 移除环境IP
                    newIps = currentIps.filter(ip => !env_ips.includes(ip));
                } else {
                    // overwrite: 直接覆盖（env_ips 为空即清空）
                    newIps = [...env_ips];
                }

                await pool.query(
                    'UPDATE pipeline_config SET env_ips = ?, sync_time = NOW() WHERE id = ?',
                    [newIps.join(','), parseInt(id)]
                );
                successCount++;
            } catch (e) {
                failedCount++;
                errors.push({ id, error: e.message });
            }
        }

        const actionLabel = action === 'add' ? '添加' : (action === 'remove' ? '移除' : '覆盖');
        log.info(`[批量环境管理] ${actionLabel}环境: 成功=${successCount}, 失败=${failedCount}`);
        res.json({ success: true, successCount, failedCount, errors });
    } catch (error) {
        log.error('[批量环境管理] 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取可添加到环境的所有流水线（从测试场景）
 * GET /api/pipelines/available?env_ip=xxx
 */
router.get('/api/pipelines/available', async (req, res) => {
    try {
        const { env_ip, catalog, version } = req.query;

        // 查询所有流水线配置
        let whereClause = 'WHERE is_active = 1';
        const params = [];

        if (catalog) {
            whereClause += ' AND catalog = ?';
            params.push(catalog);
        }
        if (version) {
            whereClause += ' AND version = ?';
            params.push(version);
        }

        const [pipelines] = await pool.query(
            `SELECT id, pipeline_id, pipeline_name, catalog, version, env_ips, env_version, tester
             FROM ${source(req.productCode, 'pipeline_config')} ${whereClause} ORDER BY pipeline_name`,
            params
        );

        // 如果指定了env_ip，过滤出还没有该环境的流水线
        let filteredPipelines = pipelines;
        if (env_ip) {
            filteredPipelines = pipelines.filter(p => {
                const envIps = p.env_ips ? p.env_ips.split(',').filter(ip => ip.trim()) : [];
                const envVersions = p.env_version ? p.env_version.split(/[,\s]+/).filter(p => /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(p)) : [];
                return !envIps.includes(env_ip) && !envVersions.includes(env_ip);
            });
        }

        // 按catalog分组
        const grouped = {};
        for (const p of filteredPipelines) {
            const cat = p.catalog || '未分类';
            if (!grouped[cat]) grouped[cat] = [];
            grouped[cat].push({
                id: p.id,
                pipeline_id: p.pipeline_id,
                pipeline_name: p.pipeline_name,
                version: p.version,
                tester: p.tester
            });
        }

        res.json({
            data: filteredPipelines,
            grouped: grouped,
            total: filteredPipelines.length
        });
    } catch (error) {
        log.error('[可用流水线] 获取失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 为环境添加流水线
 * POST /api/env-pipelines/:env_ip/pipelines
 * body: { pipeline_ids: [1,2,3], mode: 'add' } 或 { pipeline_names: ['name1','name2'] }
 * 只允许为已导入的环境添加流水线
 */
router.post('/api/env-pipelines/:env_ip/pipelines', async (req, res) => {
    try {
        const { env_ip } = req.params;
        const { pipeline_ids, pipeline_names, mode = 'add' } = req.body;

        // 检查环境是否已导入
        const [envInfoRows] = opsPool ? await opsPool.query(
            `SELECT cluster_ip FROM ${source(req.productCode, 'env_info')} WHERE cluster_ip = ?`,
            [env_ip]
        ) : [[]];

        if (envInfoRows.length === 0) {
            return res.status(404).json({ error: '该环境未导入，无法添加流水线' });
        }

        let targetIds = pipeline_ids;

        // 如果通过名称查找
        if (!targetIds && pipeline_names && Array.isArray(pipeline_names)) {
            const placeholders = pipeline_names.map(() => '?').join(',');
            const [rows] = await pool.query(
                `SELECT id FROM ${source(req.productCode, 'pipeline_config')} WHERE pipeline_name IN (${placeholders})`,
                pipeline_names
            );
            targetIds = rows.map(r => r.id);
        }

        if (!targetIds || targetIds.length === 0) {
            return res.status(400).json({ error: '未指定要操作的流水线' });
        }

        let successCount = 0;
        let failedCount = 0;
        const errors = [];

        for (const id of targetIds) {
            try {
                const [rows] = await pool.query(`SELECT env_ips FROM ${source(req.productCode, 'pipeline_config')} WHERE id = ?`, [parseInt(id)]);
                if (rows.length === 0) {
                    failedCount++;
                    errors.push({ id, error: '配置不存在' });
                    continue;
                }

                const currentIps = rows[0].env_ips
                    ? rows[0].env_ips.split(',').filter(ip => ip.trim())
                    : [];

                let newIps;
                if (mode === 'add') {
                    if (!currentIps.includes(env_ip)) {
                        newIps = [...currentIps, env_ip];
                    } else {
                        newIps = currentIps;
                    }
                } else if (mode === 'remove') {
                    newIps = currentIps.filter(ip => ip !== env_ip);
                } else {
                    failedCount++;
                    errors.push({ id, error: '无效的mode' });
                    continue;
                }

                await pool.query(
                    'UPDATE pipeline_config SET env_ips = ?, sync_time = NOW() WHERE id = ?',
                    [newIps.join(','), parseInt(id)]
                );
                successCount++;
            } catch (e) {
                failedCount++;
                errors.push({ id, error: e.message });
            }
        }

        log.info(`[环境流水线] ${env_ip} ${mode === 'add' ? '添加' : '移除'}流水线: 成功=${successCount}, 失败=${failedCount}`);
        res.json({ success: true, successCount, failedCount, errors });
    } catch (error) {
        log.error('[环境流水线] 添加流水线失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 测试任务 (Plan) ↔ 流水线 关联路由 ====================
// 关联存储在 dfx-ops-console tp_plan_pipeline_link 表
// 双向：测试用例页测试任务 tab 给 Plan 绑流水线，流水线详情页反向查看关联的 Plan

// 查 Plan 已绑的流水线列表

// 查流水线已绑的 Plan 列表（流水线详情页反向查看）
router.get('/api/pipeline/:pipelineId/tp-plans', async (req, res) => {
    try {
        const pipelineId = parseInt(req.params.pipelineId, 10);
        if (isNaN(pipelineId)) return res.status(400).json({ code: 1, msg: 'pipelineId 必须是数字' });
        if (!opsPool) return res.status(500).json({ code: 1, msg: 'opsPool 未初始化' });
        const [rows] = await opsPool.query(
            `SELECT id, plan_id, plan_name, pipeline_id, pipeline_name, created_at, created_by${req.productCode ? ',pipeline_info_id' : ''} FROM ${source(req.productCode, 'tp_plan_pipeline_link')} WHERE ${req.productCode ? 'pipeline_info_id' : 'pipeline_id'} = ?${req.productCode ? ' AND tp_project_id=?' : ''} ORDER BY created_at DESC`,
            req.productCode ? [pipelineId,tpProxy.forProduct(req.productCode).projectId] : [pipelineId]
        );
        res.json({ code: 0, data: rows });
    } catch (e) {
        log.error('[Plan-流水线关联] 反向查询失败: ' + e.message);
        res.status(e.status || 500).json({ code: 1, msg: e.message });
    }
});

// 绑定 Plan ↔ 流水线

// 解绑单个关联

module.exports = {
    init,
    setHardwarePool,
    setOpsPool,
    router
};