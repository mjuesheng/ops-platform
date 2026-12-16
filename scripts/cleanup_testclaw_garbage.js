#!/usr/bin/env node
/**
 * 清理 testclaw 运维历史里的两类垃圾（默认只预演，不加 --apply 不写库）：
 *
 *   1. 空壳占位：result_id LIKE 'task_%' AND raw_report IS NULL
 *      AND env_status IN ('failed','pending','timeout')
 *      —— 建了任务但从未产出报告，执行机故障/超时留下的行。
 *   2. 调试探针：env_name LIKE 'probe%' OR init_prompt LIKE 'probe%'
 *      OR env_name IN ('t','unknown')
 *      —— 技能调试时推进来的假记录。
 *
 * 不动：有报告的 task 行、报告行、以及 cluster_ip 不在 env_info 的 820 条
 * 历史报告（后者需要人工确认是不是未登记环境）。
 *
 * 用法：
 *   DB_HOST=198.51.100.46 DB_USER=root DB_PASSWORD=*** DB_NAME=dfx_ops_console \
 *     node scripts/cleanup_testclaw_garbage.js            # 预演
 *   ... node scripts/cleanup_testclaw_garbage.js --apply  # 备份后删除
 */
const mysql = require('mysql2/promise');

const APPLY = process.argv.includes('--apply');
// 一次性历史口径：只动 2026-11-12 之前的记录，避免误删上线后的新失败。
const CUTOFF = "create_time < '2026-11-12'";
// 只清"无报告、无错误、无会话"的纯空壳；有 error_msg / codex_thread_id 的是
// 真实失败巡检，必须保留并正常显示。pending 是进行中，也不动。
const EMPTY_WHERE = "result_id LIKE 'task\\_%' AND raw_report IS NULL"
    + " AND env_status IN ('failed','timeout')"
    + " AND error_msg IS NULL AND codex_thread_id IS NULL"
    + ` AND ${CUTOFF}`;
const PROBE_WHERE = "(env_name LIKE 'probe%' OR init_prompt LIKE 'probe%'"
    + ` OR env_name IN ('t','unknown')) AND ${CUTOFF}`;
const WHERE = `(${EMPTY_WHERE}) OR (${PROBE_WHERE})`;
const BACKUP_SUFFIX = '_bak_20261111';

(async () => {
    const conn = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'dfx_ops_console_debug',
        timezone: '+08:00',
    });

    const [[emptyCount]] = await conn.query(
        `SELECT COUNT(*) c FROM testclaw_results_new WHERE ${EMPTY_WHERE}`);
    const [[probeCount]] = await conn.query(
        `SELECT COUNT(*) c FROM testclaw_results_new WHERE ${PROBE_WHERE}`);
    const [[total]] = await conn.query('SELECT COUNT(*) c FROM testclaw_results_new');
    console.log('待清理:', { empty_placeholders: emptyCount.c, probe_reports: probeCount.c,
        total_rows: total.c });

    const [samples] = await conn.query(
        `SELECT id, result_id, env_name, env_status, total, create_time
           FROM testclaw_results_new WHERE ${WHERE} ORDER BY id DESC LIMIT 10`);
    console.table(samples);

    if (!APPLY) {
        console.log('\n预演结束，未写库。确认后加 --apply 执行（会先建备份表）。');
        await conn.end();
        return;
    }

    const resultBak = `testclaw_results_new${BACKUP_SUFFIX}`;
    const anomalyBak = `testclaw_anomalies${BACKUP_SUFFIX}`;

    // DDL 会隐式提交，先建好备份表，再把备份+删除放进同一个事务。
    await conn.query(`CREATE TABLE IF NOT EXISTS \`${resultBak}\` LIKE testclaw_results_new`);
    await conn.query(`CREATE TABLE IF NOT EXISTS \`${anomalyBak}\` LIKE testclaw_anomalies`);

    await conn.beginTransaction();
    try {
        const [r1] = await conn.query(
            `INSERT INTO \`${resultBak}\` SELECT * FROM testclaw_results_new WHERE ${WHERE}`);
        const [r2] = await conn.query(
            `INSERT INTO \`${anomalyBak}\`
             SELECT a.* FROM testclaw_anomalies a
               JOIN \`${resultBak}\` b ON b.result_id = a.result_id`);
        const [r3] = await conn.query(
            `DELETE a FROM testclaw_anomalies a
               JOIN \`${resultBak}\` b ON b.result_id = a.result_id`);
        const [r4] = await conn.query(
            `DELETE FROM testclaw_results_new WHERE ${WHERE}`);
        await conn.commit();
        console.log('\n已清理（已备份）:', {
            backed_up_results: r1.affectedRows,
            backed_up_anomalies: r2.affectedRows,
            deleted_anomalies: r3.affectedRows,
            deleted_results: r4.affectedRows,
            backup_tables: [resultBak, anomalyBak],
        });
    } catch (e) {
        await conn.rollback();
        console.error('清理失败，已回滚:', e.message);
        process.exitCode = 1;
    } finally {
        await conn.end();
    }
})().catch(e => { console.error(e.message); process.exit(1); });
