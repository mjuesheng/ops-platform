#!/usr/bin/env node
/**
 * 修复旧版 JSON 上报路径丢失的 AI 诊断字段（默认只预演，加 --apply 才写库）。
 *
 * 背景：ops-report 的 push_to_dfx.py 最终上报走 /api/reports/json（旧接口）。
 * 旧接口原来直接 INSERT testclaw_anomalies：既不带 disposition /
 * disposition_confidence / disposition_evidence / diagnosis_note，也不写
 * source_item_key，于是
 *   1. AI 诊断只存在于 raw_report 里，页面上看不到；
 *   2. 每次重推都多插一批重复异常（无 key 的行也退不了场）。
 *
 * 平台已改为统一走 report_ingest.upsertAnomalies。本脚本把已经入库的
 * raw_report 重新按规范 upsert 一遍，补齐诊断并让重复行退场。
 *
 * 只处理「报告里带诊断、但库里没有落库」的结果；诊断已经齐的结果跳过，
 * 所以不会给历史数据批量补建 review 条目。
 *
 * 用法：
 *   node scripts/repair_legacy_report_diagnosis.js            # 预演
 *   node scripts/repair_legacy_report_diagnosis.js --apply    # 写库
 */
const mysql = require('mysql2/promise');
const cfg = require('../config');
const reportIngest = require('../Service/dfx_platform/report_ingest');

const APPLY = process.argv.includes('--apply');

(async () => {
    const env = process.env.OPS_ENV || 'debug';
    const dbCfg = cfg.loadDatabaseConfig().platform_db[env];
    const conn = await mysql.createConnection(Object.assign({}, dbCfg, { dateStrings: true }));
    try {
        const [rows] = await conn.query(
            `SELECT r.result_id, r.raw_report,
                    SUM(a.disposition IS NOT NULL) diagnosed,
                    COUNT(*) total
               FROM testclaw_results_new r
               JOIN testclaw_anomalies a ON a.result_id = r.result_id AND a.is_current = 1
              WHERE r.raw_report LIKE '%"disposition"%'
              GROUP BY r.result_id, r.raw_report`
        );
        console.log(`候选结果：${rows.length}`);
        let changed = 0;
        for (const row of rows) {
            let raw;
            try { raw = JSON.parse(row.raw_report); } catch (_) { continue; }
            const anomalies = Array.isArray(raw.anomalies) ? raw.anomalies : [];
            const withDisp = anomalies.filter(a => a && a.disposition).length;
            if (!withDisp) continue;
            if (Number(row.diagnosed) >= withDisp) {
                console.log(`  跳过 ${row.result_id}（已有 ${row.diagnosed} 条诊断）`);
                continue;
            }
            console.log(`  ${row.result_id}: 异常 ${row.total} 行 / 诊断 ${row.diagnosed} → 报告里 ${withDisp} 条带诊断`);
            if (!APPLY) continue;
            await conn.beginTransaction();
            try {
                await reportIngest.upsertAnomalies({}, conn, {
                    resultId: row.result_id,
                    anomalies,
                    protocolVersion: reportIngest.REPORT_PROTOCOL_V2,
                    checkCompleteness: 'complete',
                });
                await conn.query(
                    `UPDATE testclaw_results_new
                        SET machine_revision = COALESCE(machine_revision, 0) + 1
                      WHERE result_id = ?`, [row.result_id]);
                await conn.commit();
                changed += 1;
            } catch (e) {
                await conn.rollback();
                console.error(`  修复失败 ${row.result_id}: ${e.message}`);
            }
        }
        console.log(APPLY ? `已修复 ${changed} 条结果` : '预演完成，加 --apply 写库');
    } finally {
        await conn.end();
    }
})().catch(e => { console.error(e); process.exit(1); });
