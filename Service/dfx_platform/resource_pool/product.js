'use strict';
const {canonicalProduct}=require('../../api_server/modules/product-codes');
function productOf(resource) {
  const d=resource.descriptor || {};
  const category=String(resource.category || '').toUpperCase();
  return category==='CLUSTER'?'hci':canonicalProduct(d.product) || canonicalProduct(category);
}
function ipOf(d) {return d && (d.cluster_ip || d.host || d.ip);}
async function scope(pool, client, code) {
  const current=canonicalProduct(code) || code;
  const [rows]=await pool.query('SELECT cluster_ip,platform_product_code FROM env_info WHERE cluster_ip IS NOT NULL');
  const assigned=new Map(rows.map(r=>[r.cluster_ip,canonicalProduct(r.platform_product_code)]));
  function owns(resource) {
    const ip=ipOf(resource.descriptor);
    if (ip && assigned.has(ip)) return assigned.get(ip)===current && (!productOf(resource) || productOf(resource)===current);
    return productOf(resource)===current;
  }
  async function ownsId(id) {
    if (typeof id!=='string' || !id) return false;
    const rows=await client.listResources({_id:id});
    return rows.some(r=>String(r._id)===id && owns(r));
  }
  return {owns,ownsId,assigned};
}
module.exports={scope,productOf,ipOf};