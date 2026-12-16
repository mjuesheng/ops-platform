'use strict';
const { randomUUID } = require('node:crypto');
const { MonitorError } = require('./client');

/**
 * 接入作业回执。
 *
 * 平台自建监控后不再有「远端绑定」：监控状态以 env_info 为准，
 * platform_monitor_binding 停用（表保留，便于回滚核对）。
 */
function createStore(pool) {
    async function rows(sql, args) { return (await pool.query(sql, args))[0]; }
    async function acquire(product, env, actor, operation) {
        // 超时未收尾的作业先释放占位，否则同一环境永远接不上第二次。
        await rows(`UPDATE platform_monitor_attempt SET active_env_id=NULL,state='unknown'
                    WHERE active_env_id=? AND updated_at < DATE_SUB(NOW(),INTERVAL 30 MINUTE)`, [env.id]);
        const id = randomUUID();
        try {
            await rows(`INSERT INTO platform_monitor_attempt
                (id,env_id,product_code,cluster_ip,actor,operation,state,steps_json,active_env_id)
                VALUES(?,?,?,?,?,?,'running','[]',?)`, [id, env.id, product, env.cluster_ip, actor, operation, env.id]);
        } catch (e) {
            if (e.code !== 'ER_DUP_ENTRY') throw e;
            throw new MonitorError(409, '此环境已有接入操作，请查看最近回执');
        }
        return id;
    }
    async function save(id, state, steps) {
        const updated = await rows(`UPDATE platform_monitor_attempt SET state=?,steps_json=?,
            active_env_id=IF(?='running',env_id,NULL) WHERE id=? AND state='running'`,
            [state, JSON.stringify(steps), state, id]);
        if (updated.affectedRows !== 1) throw new MonitorError(409, '本次操作已过期，请刷新核对');
    }
    return {
        acquire, save,
        async attempts(product) {
            await rows(`UPDATE platform_monitor_attempt SET active_env_id=NULL,state='unknown'
                WHERE product_code=? AND state='running' AND updated_at < DATE_SUB(NOW(),INTERVAL 30 MINUTE)`, [product]);
            const records = await rows(`SELECT id,env_id,cluster_ip,actor,operation,state,steps_json,updated_at
                FROM platform_monitor_attempt WHERE product_code=? ORDER BY created_at DESC,id DESC LIMIT 100`, [product]);
            return records.map(({ steps_json, ...r }) => ({ ...r, steps: JSON.parse(steps_json) }));
        },
    };
}
module.exports = { createStore };
