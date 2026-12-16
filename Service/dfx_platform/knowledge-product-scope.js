'use strict';
const { aliasesFor } = require('../api_server/modules/product-codes');

// Runs before the existing handler, including mutations and downloads. Unscoped
// service callbacks and legacy clients retain the module's original semantics.
function requireRow(pool, sql, parameter, nativeProduct = false) {
    return async (req, res, next) => {
        if (!req.productCode) return next();
        try {
            const [rows] = await pool().query(sql, [req.params[parameter], nativeProduct ? aliasesFor(req.productCode) : req.productCode]);
            if (!rows.length) return res.status(404).json({ success: false, error: 'NOT_FOUND' });
            next();
        } catch (error) { next(error); }
    };
}

function guardExperience(router, pool) {
    const root = '/api/testclaw';
    const byAnomaly = requireRow(pool,
        'SELECT 1 FROM testclaw_anomalies a JOIN testclaw_results_new r ON r.result_id=a.result_id'
        + ' WHERE a.id=? AND r.platform_product_code=? LIMIT 1', 'id');
    router.use(root + '/anomalies/:id/feedback-events', byAnomaly);
    router.use(root + '/anomalies/:id/experience-drafts', byAnomaly);
    router.use(root + '/experience-drafts/:id', requireRow(pool,
        'SELECT 1 FROM anomaly_experience_draft d JOIN testclaw_anomalies a ON a.id=d.anomaly_id'
        + ' JOIN testclaw_results_new r ON r.result_id=a.result_id WHERE d.id=? AND r.platform_product_code=? LIMIT 1', 'id'));
    router.use(root + '/actions/:id', requireRow(pool,
        'SELECT 1 FROM ops_ai_action ac LEFT JOIN product_knowledge_draft pk ON pk.id=ac.product_knowledge_draft_id'
        + ' LEFT JOIN anomaly_experience_draft d ON d.id=ac.draft_id'
        + ' LEFT JOIN testclaw_anomalies a ON a.id=COALESCE(d.anomaly_id,ac.anomaly_id)'
        + ' LEFT JOIN testclaw_results_new r ON r.result_id=a.result_id'
        + ' WHERE ac.id=? AND LOWER(COALESCE(pk.product_id,r.platform_product_code,'
        + " CASE WHEN ac.action_type='prepare_product_knowledge' AND JSON_UNQUOTE(JSON_EXTRACT(ac.input_json,'$.mode'))='source_check'"
        + " THEN JSON_UNQUOTE(JSON_EXTRACT(ac.input_json,'$.product_id')) END)) IN (?) LIMIT 1", 'id', true));
}

function guardProductDrafts(router, pool) {
    router.use('/api/testclaw/product-knowledge/drafts/:id', requireRow(pool,
        'SELECT 1 FROM product_knowledge_draft WHERE id=? AND LOWER(product_id) IN (?) LIMIT 1', 'id', true));
}

module.exports = { guardExperience, guardProductDrafts };

