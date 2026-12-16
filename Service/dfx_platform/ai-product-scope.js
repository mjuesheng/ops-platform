'use strict';

const { createHash } = require('crypto');

function scopedUser(actor, product) {
    if (!product) return actor;
    return 'product-' + createHash('sha256').update(JSON.stringify([actor, product])).digest('hex');
}

function assistantBackend(remote, ip) {
    return remote ? 'csc:' + createHash('sha256').update(String(ip || '').trim()).digest('hex') : 'local-csc';
}

const { StringDecoder } = require('string_decoder');

function sessionId(row) { return String(row && (row.id || row.session_id || row.cid) || ''); }

async function taskInProduct(db, taskId, product) {
    const [rows] = await db.query('SELECT 1 FROM testclaw_results_new WHERE result_id=? AND platform_product_code=? LIMIT 1', [taskId, product]);
    return rows.length > 0;
}

async function recordSession(db, actor, backend, id, product) {
    if (!product) return;
    if (!id) throw new Error('执行端未返回会话编号');
    // Device IDs cannot be reassigned by retrying create in a different product.
    await db.query('INSERT INTO ops_ai_session_product(employee_id,backend_key,session_id,product_code) VALUES(?,?,?,?)'
        + ' ON DUPLICATE KEY UPDATE session_id=VALUES(session_id)', [actor, backend, id, product]);
    const [rows] = await db.query('SELECT product_code FROM ops_ai_session_product WHERE employee_id=? AND backend_key=? AND session_id=?',
        [actor, backend, id]);
    if (rows[0]?.product_code !== product) throw new Error('执行端会话的产品归属冲突');
}

async function sessionEvidence(db, actor, backend, daemon) {
    let sql = 'SELECT session_id,product_code FROM ops_ai_session_product WHERE employee_id=? AND backend_key=?';
    const args = [actor, backend];
    if (daemon) {
        sql += ' UNION ALL SELECT codex_thread_id,platform_product_code FROM testclaw_results_new'
            + ' WHERE codex_employee_id=? AND codex_daemon_id=? AND codex_thread_id IS NOT NULL';
        args.push(actor, daemon);
    }
    const [rows] = await db.query(sql, args);
    // Conflicting historical attributions must not reveal a session in either product.
    const owners = new Map();
    for (const {session_id:id, product_code:code} of rows) {
        if (!id || !code) continue;
        owners.set(id, !owners.has(id) || owners.get(id) === code ? code : null);
    }
    return owners;
}

function visibleSessions(rows, evidence, product) {
    const byId = new Map(rows.map(row => [sessionId(row), row]));
    const memo = new Map(evidence);
    function owner(id) {
        const trail = new Set();
        while (id && !memo.has(id) && !trail.has(id)) {
            trail.add(id);
            const row = byId.get(id);
            id = String(row && (row.parentID || row.parent_id) || '');
        }
        const found = memo.get(id) || null;
        for (const item of trail) memo.set(item,found);
        return found;
    }
    return rows.filter(row => owner(sessionId(row)) === product);
}

// A device stream contains all sessions in a workspace. Frame boundaries and UTF-8
// characters can span chunks. Unknown event shapes are kept out of a scoped stream.
function scopedStream(cid, write) {
    let text = '';
    const decoder = new StringDecoder('utf8');
    return chunk => {
        text += decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        let match;
        while ((match = /\r?\n\r?\n/.exec(text))) {
            const frame = text.slice(0,match.index);
            text = text.slice(match.index + match[0].length);
            const data = frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n');
            if (!data) { write(': keepalive\n\n'); continue; }
            try {
                const evt = JSON.parse(data);
                const p = evt?.properties;
                const ids = [p?.sessionID, p?.info?.sessionID, p?.part?.sessionID];
                if (typeof evt?.type === 'string' && evt.type.startsWith('session.')) ids.push(p?.info?.id);
                const explicit = ids.filter(Boolean);
                if (explicit.length && explicit.every(id => id === cid)) write(frame + '\n\n');
            } catch { /* malformed events do not identify a session */ }
        }
        if (text.length > 2 * 1024 * 1024) throw new Error('会话事件帧过大');
    };
}

module.exports = { scopedUser, assistantBackend, taskInProduct, recordSession, sessionEvidence, visibleSessions, scopedStream, sessionId };

