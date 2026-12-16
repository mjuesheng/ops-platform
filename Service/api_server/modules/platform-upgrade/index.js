'use strict';
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const multer = require('multer');
const {createFiles} = require('./files');
const {createBatches} = require('./batches');
const {checkProduct, user, rows, fail, randomUUID, legacyProductSQL, fileName, text, hashFile} = require('./common');

const processWorker = os.hostname().slice(0,100)+'/'+process.pid+'/'+randomUUID();
function createRouter(options) {
  const {pool, external} = options;
  const worker = options.worker || processWorker;
  const dir = options.dir || require('../../../../config').loadUpgradePkgConfig().upgrade_pkg?.mount_path || '/var/dfx-ops-console/upgrade_pkg';
  const uploadStaging = path.join(dir, '.upload');
  fs.mkdirSync(uploadStaging, {recursive:true});
  const uploadLimit = Number(process.env.OPS_UPGRADE_UPLOAD_MAX_BYTES) || 4 * 1024 * 1024 * 1024;
  const packageUpload = multer({
    storage: multer.diskStorage({
      destination: (req,file,cb)=>cb(null,uploadStaging),
      filename: (req,file,cb)=>cb(null,`${Date.now()}-${randomUUID()}.part`)
    }),
    limits: {fileSize:uploadLimit}
  });
  const origins = options.sourceOrigins || (process.env.OPS_UPGRADE_DOWNLOAD_ORIGINS || '').split(',').map(s=>s.trim()).filter(Boolean);
  const files = createFiles(pool, dir, worker, origins, options.fetch);
  const batches = createBatches({
    pool,external,dir,worker,logDir: options.logDir || process.env.OPS_UPGRADE_LOG_DIR || '/var/lib/dfx-ops-console/upgrade-jobs',
    pythonBin:process.env.OPS_UPGRADE_PYTHON || 'python3',
    script:path.resolve(__dirname,'../../../../scripts/upgrade/acg_console_upgrade.py'),
    get legacy(){return options.legacy || require('../../../dfx_platform/upgrade');},
    get ssh(){return options.ssh || require('../ssh');},
    launchAcg: options.launchAcg
  });
  const router = express.Router();
  function sendUpgradeError(res,e) {
    const status = e.code==='LIMIT_FILE_SIZE' ? 400 : ([400,401,403,404,409,503].includes(e.status) ? e.status : 500);
    if (status===500) console.error('[platform-upgrade]', e.code || e.name);
    res.status(status).json({code:1,msg:status===500?'升级数据暂时不可用，请检查数据库迁移和服务日志':(e.code==='LIMIT_FILE_SIZE'?'升级包超过大小限制':e.message)});
  }
  function uploadSingle(req,res,next) {
    packageUpload.single('file')(req,res,err=>{ if(err) return sendUpgradeError(res,err); next(); });
  }
  function route(method, pathname, role, run) {
    router[method](pathname,async(req,res)=>{
      try {
        const actor=user(req,role), p=checkProduct(req);
        if(req.body?.product_code && req.body.product_code!==p) fail(400,'请求产品与当前产品不一致');
        const result=await run(p,String(actor),req.body || {},req.params,req);
        res.json({code:0,data:result ?? {}});
      } catch(e) {
        sendUpgradeError(res,e);
      }
    });
  }
  // 直接上传升级包：先写 .upload 临时目录，校验文件名/扩展名后再原子移动到升级包目录并登记。
  router.post('/packages/upload',
    (req,res,next)=>{ try{ user(req,'operator'); checkProduct(req); next(); } catch(e){ sendUpgradeError(res,e); } },
    uploadSingle,
    async(req,res)=>{
      let finalPath=null;
      // 只有本请求真的把文件移入正式目录后，失败清理才有权删除它；
      // 否则同名冲突（409）抛错时会把目录里原有的正式升级包删掉。
      let moved=false;
      try {
        const p=checkProduct(req), actor=String(user(req,'operator'));
        if(!req.file) fail(400,'请选择升级包文件');
        const filename=fileName(req.file.originalname);
        if((p==='acg') !== /\.bin$/i.test(filename)) fail(400,'ACG 升级包须为 .bin，通用升级包须为 .pkg');
        const version=text(req.body?.version,90,'版本');
        finalPath=path.join(dir,filename);
        if(fs.existsSync(finalPath)) fail(409,'升级包文件已存在');
        await fs.promises.rename(req.file.path,finalPath);
        moved=true;
        const stat=await fs.promises.stat(finalPath);
        const sha256=await hashFile(finalPath);
        const id=randomUUID();
        await pool.query('INSERT INTO platform_upgrade_package(id,product_code,version,filename,sha256,size_bytes,created_by) VALUES(?,?,?,?,?,?,?)',[id,p,version,filename,sha256,stat.size,actor]);
        const {packageArch}=await import('./arch.mjs');
        const downloadId=randomUUID();
        await pool.query("INSERT INTO platform_upgrade_download(id,product_code,url,filename,target_path,arch,published_sha,active_file,status,bytes_done,total_bytes,created_by,worker_id) VALUES(?,?,?,?,?,?,?,NULL,'succeeded',?,?,?,?)",
          [downloadId,p,'本地上传',filename,finalPath,packageArch(filename),sha256,stat.size,stat.size,actor,processWorker]);
        res.json({code:0,data:{id,filename,version,sha256,size_bytes:stat.size}});
      } catch(e) {
        if(req.file?.path) await fs.promises.unlink(req.file.path).catch(()=>{});
        if(moved && finalPath) await fs.promises.unlink(finalPath).catch(()=>{});
        sendUpgradeError(res,e);
      }
    });
  route('get','/overview','viewer',async(p,actor,input,params,req)=>{
    const [inventory,environments,history,items]=await Promise.all([
      files.inventory(p),
      rows(pool,'SELECT id,env_key,cluster_ip,arch FROM env_info WHERE platform_product_code=? ORDER BY cluster_ip',[p]),
      rows(pool,`SELECT r.id,r.cluster_ip,r.upgrade_file,r.product_version,r.status,r.start_time,r.end_time
        FROM upgrade_record r LEFT JOIN env_info e ON e.cluster_ip=r.cluster_ip
        WHERE ${legacyProductSQL}=? ORDER BY r.start_time DESC,r.id DESC LIMIT 200`,[p]),
      batches.list(p)
    ]);
    return {...inventory,environments,history,batches:items,product:p,role:req.platformActor.role};
  });
  route('get','/history/:id/log','viewer',async(p,a,i,x)=>{
    if(!/^\d+$/.test(x.id))fail(400,'记录号无效');
    const [item]=await rows(pool,`SELECT RIGHT(r.log_content,120000) AS log,r.status,r.error_msg FROM upgrade_record r
      LEFT JOIN env_info e ON e.cluster_ip=r.cluster_ip WHERE r.id=? AND ${legacyProductSQL}=?`,[x.id,p]);
    if(!item)fail(404,'当前产品没有该升级记录');
    return {log:item.log||item.error_msg||''};
  });
  route('post','/packages','operator',(p,a,i)=>files.register(p,a,i));
  route('delete','/packages/:id','admin',(p,a,i,x)=>files.retire(p,x.id));
  route('get','/batches/:id','viewer',(p,a,i,x)=>batches.detail(p,x.id));
  route('post','/batches','operator',(p,a,i)=>batches.create(p,a,i));
  route('post','/precheck','operator',(p,a,i)=>batches.precheck(p,i));
  route('get','/records','viewer',(p,a,i,x,req)=>batches.records(p,Number(req.query.page || 1)));
  route('post','/batches/:id/cancel','operator',(p,a,i,x,req)=>{
    if(p!=='acg')user(req,'admin');
    return batches.cancel(p,x.id);
  });
  route('post','/batches/:id/targets/:target/cancel','operator',(p,a,i,x,req)=>{
    if(p!=='acg')user(req,'admin');
    return batches.cancel(p,x.id,x.target);
  });
  route('get','/targets/:id/log','viewer',(p,a,i,x)=>batches.logs(p,x.id));
  route('post','/targets/:id/reconcile','admin',(p,a,i,x)=>batches.resolve(p,a,x.id,i));
  route('post','/downloads','operator',(p,a,i)=>files.start(p,a,i));
  route('post','/downloads/:id/cancel','operator',(p,a,i,x)=>files.cancel(p,x.id));
  route('delete','/downloads/:id','admin',(p,a,i,x)=>files.remove(p,x.id));

  // ACG 独立升级接口：与参考平台的 ACG 批次/作业/记录语义对齐，沿用现有执行器与产品隔离。
  route('get','/acg-upgrade/batches','viewer',(p,a,i,x,req)=>batches.acgList(p,{page:req.query.page,page_size:req.query.page_size,status:req.query.status}));
  route('post','/acg-upgrade/batches','operator',async(p,a,i)=>{
    const input={...i, request_key:i.request_key||randomUUID()};
    if(!input.env_ids && Array.isArray(input.env_keys)){
      const keys=[...new Set(input.env_keys.map(value=>String(value).trim()).filter(Boolean))];
      if(!keys.length||keys.length>200) fail(400,'请选择 1 至 200 个登记环境');
      const list=await rows(pool,`SELECT id,env_key FROM env_info WHERE platform_product_code=? AND env_key IN (${keys.map(()=>'?').join(',')})`,[p,...keys]);
      if(list.length!==keys.length) fail(404,'部分目标环境不存在');
      input.env_ids=list.map(item=>item.id);
    }
    if(!input.package_id && input.file){
      const filename=path.basename(String(input.file));
      const [pkg]=await rows(pool,'SELECT id FROM platform_upgrade_package WHERE product_code=? AND filename=? AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1',[p,filename]);
      if(pkg) input.package_id=pkg.id;
      else {
        const [download]=await rows(pool,"SELECT published_sha,total_bytes,bytes_done FROM platform_upgrade_download WHERE product_code=? AND filename=? AND status='succeeded' ORDER BY created_at DESC LIMIT 1",[p,filename]);
        const full=path.join(dir,filename), exists=fs.existsSync(full);
        if(!download&&!exists) fail(404,'升级包文件不存在');
        const sha=download?.published_sha||(exists?await hashFile(full):'');
        const size=Number(download?.total_bytes||(exists?(await fs.promises.stat(full)).size:0));
        if(!sha) fail(400,'升级包校验信息缺失');
        const id=randomUUID();
        await pool.query('INSERT INTO platform_upgrade_package(id,product_code,version,filename,sha256,size_bytes,created_by) VALUES(?,?,?,?,?,?,?)',[id,p,String(input.version||filename).slice(0,90),filename,sha,size,a]);
        input.package_id=id;
      }
    }
    const created=await batches.create(p,a,input);
    return batches.acgDetail(p,created.id);
  });
  route('get','/acg-upgrade/batches/:id','viewer',(p,a,i,x)=>batches.acgDetail(p,x.id));
  route('post','/acg-upgrade/batches/:id/cancel','operator',async(p,a,i,x)=>{await batches.cancel(p,x.id);return batches.acgDetail(p,x.id);});
  route('get','/acg-upgrade/jobs/:id','viewer',(p,a,i,x)=>batches.acgJob(p,x.id));
  route('post','/acg-upgrade/jobs/:id/cancel','operator',(p,a,i,x)=>batches.acgCancelJob(p,x.id));
  route('get','/acg-upgrade/records','viewer',(p,a,i,x,req)=>batches.acgRecords(p,{page:req.query.page,page_size:req.query.page_size,env_key:req.query.env_key}));
  return router;
}
module.exports={createRouter};

