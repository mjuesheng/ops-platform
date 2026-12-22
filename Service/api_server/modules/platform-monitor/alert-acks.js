'use strict';

/**
 * 告警确认记录。
 *
 * 按「产品 + 告警身份 + 触发时间」记录确认人与时间：同一轮告警（active_at 不变）重复确认只更新
 * 确认人与时间；告警恢复后再次触发会带新的 active_at，旧确认不再生效，但保留供历史告警核对。
 */
function createAlertAcks(pool) {
    async function rows(sql, args) { return (await pool.query(sql, args))[0]; }
    return {
        async record(product, alert, actor) {
            await rows(`INSERT INTO platform_monitor_alert_ack
                (product_code,alert_key,alert_name,target,severity,active_at,actor)
                VALUES(?,?,?,?,?,?,?)
                ON DUPLICATE KEY UPDATE actor=VALUES(actor),acked_at=CURRENT_TIMESTAMP`,
                [product, alert.key, alert.name || '', alert.target || '', alert.severity || '', alert.active_at || '', actor]);
        },
        async list(product) {
            const records = await rows(`SELECT alert_key,alert_name,target,severity,actor,acked_at,active_at
                FROM platform_monitor_alert_ack WHERE product_code=? ORDER BY acked_at DESC,id DESC`, [product]);
            return records.map(row => ({
                alert_key: row.alert_key,
                alert_name: row.alert_name || '',
                target: row.target || '',
                severity: row.severity || '',
                actor: row.actor,
                acked_at: row.acked_at,
                active_at: row.active_at,
            }));
        },
    };
}
module.exports = { createAlertAcks };
