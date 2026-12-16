/**
 * 资源池映射表 CRUD
 *
 * resource_pool_mapping 表结构：
 *   id, cluster_ip, resource_id, product, registered_by, registered_at,
 *   create_time, update_time
 *
 * 由 Service/dfx_platform/resource_pool.js init() 注入 pool 实例
 */

let pool = null;

/**
 * 初始化（接收 dbPool）
 */
function init(dbPool) {
  pool = dbPool;
}

/**
 * 按 cluster_ip 查询映射
 */
async function getByClusterIp(clusterIp) {
  const [rows] = await pool.query(
    'SELECT * FROM resource_pool_mapping WHERE cluster_ip = ? LIMIT 1',
    [clusterIp]
  );
  return rows[0] || null;
}

/**
 * 按 resource_id 查询映射
 */
async function getByResourceId(resourceId) {
  const [rows] = await pool.query(
    'SELECT * FROM resource_pool_mapping WHERE resource_id = ? LIMIT 1',
    [resourceId]
  );
  return rows[0] || null;
}

/**
 * 查询全部映射
 */
async function list(filter = {}) {
  const conditions = [];
  const params = [];
  if (filter.product) {
    conditions.push('product = ?');
    params.push(filter.product);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const [rows] = await pool.query(
    `SELECT * FROM resource_pool_mapping ${where} ORDER BY update_time DESC`,
    params
  );
  return rows;
}

/**
 * 插入或更新映射（按 cluster_ip 唯一键）
 */
async function upsert(clusterIp, resourceId, product = 'hci', registeredBy = null) {
  // 先查是否存在
  const existing = await getByClusterIp(clusterIp);
  if (existing) {
    if (existing.resource_id !== resourceId) {
      await pool.query(
        'UPDATE resource_pool_mapping SET resource_id = ?, product = ?, registered_by = ?, update_time = NOW() WHERE cluster_ip = ?',
        [resourceId, product, registeredBy, clusterIp]
      );
    }
    return existing.id;
  }
  const [result] = await pool.query(
    'INSERT INTO resource_pool_mapping (cluster_ip, resource_id, product, registered_by, registered_at, create_time, update_time) VALUES (?, ?, ?, ?, NOW(), NOW(), NOW())',
    [clusterIp, resourceId, product, registeredBy]
  );
  return result.insertId;
}

/**
 * 删除映射（按 cluster_ip）
 */
async function remove(clusterIp) {
  await pool.query(
    'DELETE FROM resource_pool_mapping WHERE cluster_ip = ?',
    [clusterIp]
  );
  return true;
}

/**
 * 删除映射（按 resource_id）
 */
async function removeByResourceId(resourceId) {
  await pool.query(
    'DELETE FROM resource_pool_mapping WHERE resource_id = ?',
    [resourceId]
  );
  return true;
}

module.exports = {
  init,
  getByClusterIp,
  getByResourceId,
  list,
  upsert,
  remove,
  removeByResourceId
};
