'use strict';
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

// Historical upgrade records carry the product that owned the environment at execution time.
const legacyProductSQL = `CASE LOWER(TRIM(COALESCE(r.product,'')))
  WHEN 'hci_sec' THEN 'hci' WHEN 'hci' THEN 'hci'
  WHEN 'ske' THEN 'ske' WHEN 'ske_business' THEN 'ske' WHEN 'scp' THEN 'scp'
  WHEN 'acg' THEN 'acg' WHEN '' THEN e.platform_product_code ELSE NULL END`;
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function text(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit || /[\x00-\x1f]/.test(value)) fail(400, label+'不合法');
  return value.trim();
}
function fileName(value) {
  const name = text(value, 230, '升级包名');
  if (name !== path.win32.basename(name) || name !== path.posix.basename(name) || name.startsWith('.') ||
      /[:*?"<>|]/.test(name) || !/\.(pkg|bin)$/i.test(name)) fail(400,'请选择目录内的 .pkg 或 .bin 升级包');
  return name;
}
function uid(value) {
  if (typeof value !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)) fail(400,'无效的任务标识');
  return value;
}
async function packageFile(dir, name) {
  const root = await fs.promises.realpath(dir);
  const candidate = path.join(root,fileName(name));
  const stat = await fs.promises.lstat(candidate).catch(() => fail(404,'升级包文件不存在'));
  if (!stat.isFile() || (await fs.promises.realpath(candidate)) !== candidate) fail(400,'升级包必须是目录中的普通文件');
  return {path:candidate, size:stat.size};
}
async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function checkedFile(dir, pkg) {
  const found = await packageFile(dir,pkg.filename);
  if (Number(pkg.size_bytes)!==found.size || await hashFile(found.path)!==pkg.sha256) fail(409,'升级包内容已变化，请重新登记');
  return found.path;
}
async function transaction(pool, run) {
  const conn=await pool.getConnection();
  try { await conn.beginTransaction(); const value=await run(conn); await conn.commit(); return value; }
  catch (e) { await conn.rollback(); throw e; } finally { conn.release(); }
}
async function rows(conn,sql,params=[]) { return (await conn.query(sql,params))[0]; }
async function target(conn,product,id) {
  const list=await rows(conn,'SELECT id,cluster_ip FROM env_info WHERE id=? AND platform_product_code=?',[id,product]);
  if (!list.length || !net.isIP(list[0].cluster_ip)) fail(404,'当前产品没有该目标环境');
  return list[0];
}
function ownerStopped(worker) {
  const [host,pidText] = String(worker).split('/');
  const pid = Number(pidText);
  if(host!==require('node:os').hostname().slice(0,100) || !Number.isSafeInteger(pid) || pid<1) return false;
  if(pid===process.pid)return true; // a different run identifier on our own PID is from a prior service start
  try {process.kill(pid,0);return false;} catch(e){return e.code==='ESRCH';}
}
function checkProduct(req) {
  const p=req.productCode;
  if (typeof p!=='string' || !p || p==='all' || p==='unassigned') fail(400,'请先选择具体产品');
  return p;
}
function user(req,role) {
  const actor=req.platformActor;
  if (!actor || !actor.id) fail(401,'请使用已验证的运维平台账号登录');
  const roles=['viewer','operator','admin'];
  if (roles.indexOf(actor.role)<roles.indexOf(role)) fail(403,'当前账号没有该操作权限');
  return actor.id;
}
module.exports={legacyProductSQL,ownerStopped,fail,text,fileName,uid,packageFile,checkedFile,hashFile,rows,transaction,target,checkProduct,user,randomUUID,createHash};

