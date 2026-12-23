'use strict';

// These names are fixed by the query author; only the validated catalog code is interpolated.
const pipelineTables = new Set(['pipeline_config','pipeline_build','case_result','case_failure','test_scene_pipeline']);
const { canonicalProduct, aliasesFor } = require('../api_server/modules/product-codes');
function source(product, table, alias) {
    if (!product) return table + (alias ? ' ' + alias : '');
    if (!/^[a-z0-9_-]{1,64}$/i.test(product)) throw new Error('产品代码无效');
    const canonical = canonicalProduct(product);
    const codes = aliasesFor(canonical);
    if (!codes.length) throw new Error('未知的产品代码');
    const scopeCode = canonical.toLowerCase();
    const match = 'LOWER(TRIM(p.product)) IN (' + codes.map(code => "'" + code + "'").join(',') + ')';
    const conflicts = " AND NOT EXISTS (SELECT 1 FROM pipeline_info other WHERE other.pipeline_id=r.pipeline_id COLLATE utf8mb4_unicode_ci " +
        "AND (other.product IS NULL OR NOT (" + match.replace('p.product','other.product') + ')))';
    let condition;
    if (table === 'pipeline_info') condition = match.replace('p.product','r.product');
    else if (table === 'env_info') condition = "r.platform_product_code='" + scopeCode + "'";
    else if (table === 'test_scene') {
        const links = ' FROM test_scene_pipeline sp LEFT JOIN pipeline_info p ON p.pipeline_id=sp.pipeline_id COLLATE utf8mb4_unicode_ci WHERE sp.scene_id=r.id';
        const envs = "EXISTS (SELECT 1 FROM env_info e WHERE e.platform_product_code='" + scopeCode +
            "' AND FIND_IN_SET(e.cluster_ip COLLATE utf8mb4_unicode_ci,REPLACE(r.env_ips,' ',''))>0 AND e.cluster_ip<>'')";
        condition = "r.platform_product_code='" + scopeCode + "' OR (r.platform_product_code IS NULL AND (" +
            'EXISTS (SELECT 1' + links + ' AND ' + match + ') OR ' + envs + '))';
    } else if (table === 'tp_plan_pipeline_link') {
        // 历史界面保存流水线主键，老接口也接受过配置主键。以已保存名称消歧。
        const candidates = '(SELECT id AS legacy_id,id AS info_id,name COLLATE utf8mb4_unicode_ci AS name FROM pipeline_info UNION ' +
            'SELECT c.id AS legacy_id,p.id AS info_id,c.pipeline_name COLLATE utf8mb4_unicode_ci AS name FROM pipeline_config c JOIN pipeline_info p ON p.pipeline_id=c.pipeline_id COLLATE utf8mb4_unicode_ci)';
        const resolved = '(SELECT CASE WHEN COUNT(DISTINCT k.info_id)=1 THEN MIN(k.info_id) END FROM ' + candidates +
            " k WHERE k.legacy_id=r.pipeline_id AND (r.pipeline_name='' OR k.name=r.pipeline_name COLLATE utf8mb4_unicode_ci))";
        return "(SELECT r.*,p.id AS pipeline_info_id FROM tp_plan_pipeline_link r JOIN pipeline_info p ON p.id=CASE WHEN r.tp_project_id<>'' THEN r.pipeline_id ELSE " +
            resolved + ' END WHERE ' + match + ') ' + (alias || table);
    } else if (pipelineTables.has(table)) {
        condition = 'EXISTS (SELECT 1 FROM pipeline_info p WHERE p.pipeline_id=r.pipeline_id COLLATE utf8mb4_unicode_ci AND ' + match + ')' + conflicts;
    } else throw new Error('未知的产品数据源');
    return '(SELECT r.* FROM ' + table + ' r WHERE ' + condition + ') ' + (alias || table);
}

async function ownsAll(pool, product, table, column, ids) {
    if (!product) return true;
    const keys = [...new Set(ids.map(String))];
    if (!keys.length) return true;
    const columns = {pipeline_info:['id','pipeline_id'],pipeline_config:['id','pipeline_id','pipeline_name'],
        case_failure:['id'],env_info:['cluster_ip'],test_scene:['id'],tp_plan_pipeline_link:['id']};
    if (!columns[table]?.includes(column)) throw new Error('未知的产品资源');
    if (table === 'pipeline_info' && column === 'pipeline_id') {
        const [rows] = await pool.query('SELECT pipeline_id,product FROM pipeline_info WHERE pipeline_id IN (?)',[keys]);
        return keys.every(key => rows.some(row => row.pipeline_id === key)) &&
            rows.every(row => canonicalProduct(row.product) === canonicalProduct(product));
    }
    const [rows] = await pool.query('SELECT '+column+' AS value FROM '+source(product,table)+' WHERE '+column+' IN (?)',[keys]);
    const found = new Set(rows.map(row=>String(row.value)));
    return keys.every(key=>found.has(key));
}
function stripEnvAlias(value) {
    return String(value).trim().replace(/^[A-Za-z][\w-]*_(\d+(?:\.\d+){3})$/, '$1');
}
async function ownsEnvironments(pool, product, raw) {
    if (!product) return true;
    const keys = [...new Set(ids(raw).flatMap(value => value.split(/[,\s]+/))
        .filter(Boolean).map(stripEnvAlias))];
    if (!keys.length) return true;
    const [rows] = await pool.query(
        'SELECT id, env_key, cluster_ip, platform_product_code FROM env_info WHERE cluster_ip IN (?) OR env_key IN (?)',
        [keys, keys]
    );
    return keys.every(key => {
        const matches = rows.filter(row => row.cluster_ip === key || row.env_key === key);
        return matches.length === 1 && matches[0].platform_product_code === canonicalProduct(product);
    });
}
function ids(raw) {
    if (raw === undefined || raw === null || raw === '') return [];
    return (Array.isArray(raw) ? raw : String(raw).split(',')).map(v=>String(v).trim()).filter(Boolean);
}
module.exports = { source, ownsAll, ownsEnvironments, canonicalProduct, ids, stripEnvAlias };

