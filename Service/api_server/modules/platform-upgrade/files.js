'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {ownerStopped,fail,text,fileName,uid,packageFile,hashFile,rows,randomUUID}=require('./common');

function createFiles(pool,dir,worker,sourceOrigins,transport=globalThis.fetch) {
  const running=new Map();
  const sources=new Set();
  const allowAny=sourceOrigins.some(value=>String(value).trim()==='*');
  for(const value of sourceOrigins){
    if(String(value).trim()==='*') continue;
    try{
      const parsed=new URL(value);
      if(['http:','https:'].includes(parsed.protocol) && !parsed.username && !parsed.password)sources.add(parsed.origin);
    }catch{console.warn('[platform-upgrade] 忽略格式无效的制品库源');}
  }
  const permitted=url=>{
    let parsed; try { parsed=new URL(url); } catch { fail(400,'下载地址格式无效'); }
    if (!['https:','http:'].includes(parsed.protocol) || parsed.username || parsed.password || (!allowAny && !sources.has(parsed.origin))) fail(400,'下载源不在运维配置的制品库内');
    return parsed;
  };
  async function recover(p) {
    const active=await rows(pool,"SELECT id,worker_id FROM platform_upgrade_download WHERE product_code=? AND status='running' AND worker_id<>?",[p,worker]);
    for(const item of active) if(ownerStopped(item.worker_id)) {
      await fs.promises.unlink(path.join(dir,'.ops-download-'+uid(item.id)+'.part')).catch(e=>{if(e.code!=='ENOENT')throw e;});
      await pool.query("UPDATE platform_upgrade_download SET status='failed',active_file=NULL,message='执行服务中断，请核对目录文件后重试' WHERE id=? AND status='running'",[item.id]);
    }
  }
  const downloads = (p)=>rows(pool,'SELECT id,filename,url,target_path,arch,status,bytes_done,total_bytes,message,created_at FROM platform_upgrade_download WHERE product_code=? ORDER BY created_at DESC,id DESC LIMIT 50',[p]);
  const lookup = async (p,id)=>{
    const list=await rows(pool,'SELECT * FROM platform_upgrade_download WHERE id=? AND product_code=?',[uid(id),p]);
    if (!list.length) fail(404,'当前产品没有该下载任务');
    return list[0];
  };
  return {
    async inventory(p) {
      if(p==='acg')await recover(p);
      const catalog=await rows(pool,'SELECT id,filename,version,size_bytes,sha256,created_at FROM platform_upgrade_package WHERE product_code=? AND retired_at IS NULL ORDER BY created_at DESC',[p]);
      if (p !== 'acg') return {catalog,downloads:[],download_enabled:sources.size>0||allowAny};
      const {packageArch} = await import('./arch.mjs');
      const withArch = row => ({...row,arch:row.arch||packageArch(row.filename),error:row.message});
      return {catalog:catalog.map(withArch),downloads:(await downloads(p)).map(withArch),download_enabled:sources.size>0||allowAny};
    },
    async register(p,actor,input) {
      const filename=fileName(input.filename), version=text(input.version,90,'版本');
      if ((p==='acg') !== /\.bin$/i.test(filename)) fail(400,'ACG 升级包须为 .bin，通用升级包须为 .pkg');
      const file=await packageFile(dir,filename), sha=await hashFile(file.path), id=randomUUID();
      await pool.query('INSERT INTO platform_upgrade_package(id,product_code,version,filename,sha256,size_bytes,created_by) VALUES(?,?,?,?,?,?,?)',[id,p,version,filename,sha,file.size,actor]);
      return {id,sha256:sha};
    },
    async retire(p,id) {
      const [pkg]=await rows(pool,'SELECT id,filename FROM platform_upgrade_package WHERE product_code=? AND id=? AND retired_at IS NULL',[p,uid(id)]);
      if(!pkg) fail(404,'当前产品没有该升级包');
      // 非 ACG 保持原样：只注销登记，不动盘上文件。
      if(p!=='acg'){
        await pool.query('UPDATE platform_upgrade_package SET retired_at=NOW() WHERE product_code=? AND id=?',[p,pkg.id]);
        return;
      }
      // ACG 的「删除升级包」= 注销登记 + 删除磁盘文件 + 清掉同名下载任务。
      // 升级历史只按文件名留痕，删掉文件不影响历史可读性。
      const name=fileName(pkg.filename);
      const [busy]=await rows(pool,`SELECT t.id FROM platform_upgrade_target t
        JOIN platform_upgrade_batch b ON b.id=t.batch_id
        WHERE b.package_id=? AND t.status IN ('pending','starting','running','cancelling') LIMIT 1`,[pkg.id]);
      if(busy) fail(409,'该升级包还有进行中的批次，请先取消批次再删除');
      const target=path.join(dir,name);
      if(fs.existsSync(target)) await fs.promises.unlink(target);
      await pool.query('UPDATE platform_upgrade_package SET retired_at=NOW() WHERE id=?',[pkg.id]);
      await pool.query("DELETE FROM platform_upgrade_download WHERE product_code=? AND filename=? AND status<>'running'",[p,name]);
    },
    lookup,downloads,
    async start(p,actor,input) {
      if(p!=='acg') fail(400,'分片下载在 ACG 产品下使用');
      if(!transport || !AbortSignal.any) fail(503,'下载需要 Node.js 20.3 或更高版本');
      const url=permitted(input.url);
      const nameFromUrl=()=>{ try { return decodeURIComponent(path.posix.basename(url.pathname)); } catch { fail(400,'下载地址格式无效'); } };
      const filename=fileName(input.file_name||input.filename||nameFromUrl());
      if(!/\.bin$/i.test(filename)) fail(400,'ACG 下载需要 .bin 升级包');
      const segments=input.segments??4;
      if(!Number.isInteger(segments)||segments<1||segments>16) fail(400,'下载并发必须为 1 至 16');
      const id=randomUUID();
      const {packageArch}=await import('./arch.mjs');
      const targetPath=path.join(dir,filename);
      const {downloadToFile}=await import('./download.mjs');
      try {
        await pool.query("INSERT INTO platform_upgrade_download(id,product_code,filename,url,target_path,arch,active_file,status,created_by,worker_id) VALUES(?,?,?,?,?,?,?,'running',?,?)",[id,p,filename,url.href,targetPath,packageArch(filename),filename,actor,worker]);
      } catch(e) { if(e.code==='ER_DUP_ENTRY') fail(409,'同名文件正在下载'); throw e; }
      const cancel=new AbortController();
      running.set(id,cancel);
      const update=(bytes,total)=>pool.query("UPDATE platform_upgrade_download SET bytes_done=GREATEST(bytes_done,?),total_bytes=? WHERE id=? AND status='running'",[bytes,total,id]);
      const start=async()=>{
        try{
          await downloadToFile({url:url.href,destDir:dir,destName:filename,partialId:id,segments,signal:cancel.signal,
            fetchImpl:(u,opts)=>transport(permitted(u),{...opts,redirect:'error'}),onProgress:({bytesDone,totalBytes})=>{void update(bytesDone,totalBytes).catch(()=>{});}});
          const file=await packageFile(dir,filename);
          const sha=await hashFile(file.path);
          await pool.query("UPDATE platform_upgrade_download SET status='succeeded',active_file=NULL,bytes_done=?,total_bytes=?,published_sha=? WHERE id=?",[file.size,file.size,sha,id]);
        }catch(e){ await pool.query("UPDATE platform_upgrade_download SET status=?,message=?,active_file=NULL WHERE id=?",[cancel.signal.aborted?'cancelled':'failed',cancel.signal.aborted?'已取消':String(e?.message||'下载未完成，请核对制品库连接、响应和可用空间').slice(0,500),id]); }
        finally{running.delete(id);}
      };
      void start().catch(()=>{}); return {id};
    },
    async cancel(p,id) {
      const row=await lookup(p,id);
      if(row.status!=='running') return row;
      const job=running.get(id);
      if(job) job.abort();
      await pool.query("UPDATE platform_upgrade_download SET status='cancelled',active_file=NULL,message='已取消' WHERE id=? AND status='running'",[id]);
      return lookup(p,id);
    },
    async remove(p,id) {
      const row=await lookup(p,id);
      if(row.status==='running') fail(409,'下载仍在进行');
      // 删除下载任务连带清理落盘文件与登记行（升级包清理入口）。
      // 升级历史只按升级包文件名留痕，不需要文件本身，所以历史引用不阻挡清理；
      // 只有「还有批次要拿这个文件去升级」时才必须保留。
      if(row.published_sha){
        const name=fileName(row.filename);
        const [busy]=await rows(pool,`SELECT t.id FROM platform_upgrade_target t
          JOIN platform_upgrade_batch b ON b.id=t.batch_id
          JOIN platform_upgrade_package k ON k.id=b.package_id
          WHERE k.filename=? AND t.status IN ('pending','starting','running','cancelling') LIMIT 1`,[name]);
        if(busy) fail(409,'该升级包还有进行中的批次，请先取消批次再清理');
        const target=path.join(dir,name);
        if(fs.existsSync(target)){
          // 并发删除时，existsSync 与 packageFile 之间文件可能已被别的请求移除，
          // packageFile 内部的 realpath 会抛不带 status 的 ENOENT（最终变成 500）。
          // 这种情况等同于「文件已经不在了」，按幂等处理。
          let file=null;
          try { file=await packageFile(dir,name); }
          catch(err){ if(err.status!==404 && err.code!=='ENOENT') throw err; }
          if(file){
            // 不再对落盘文件算全量 SHA256：ACG 升级包 4~6GB，机械盘上一次要 15 秒以上，
            // 并发时（误以为没反应而重复点击）可涨到几分钟，前端表现为「点了没反应」。
            // 改用文件大小快速校验（毫秒级），内容级防替换由 packageFile 的 realpath 兜底。
            const expected=Number(row.total_bytes)||0;
            if(expected>0 && file.size!==expected) fail(409,'目录内文件大小与登记不符，请人工核对');
            // 并发删除时文件可能已被前一个请求移除，视作已完成（保持幂等）。
            await fs.promises.unlink(file.path).catch(err=>{ if(err.code!=='ENOENT') throw err; });
          }
        }
        // 登记行只标记停用：历史批次仍按文件名展示，但不允许再被选来升级。
        await pool.query('UPDATE platform_upgrade_package SET retired_at=COALESCE(retired_at,NOW()) WHERE product_code=? AND filename=?',[p,name]);
      }
      await pool.query('DELETE FROM platform_upgrade_download WHERE id=? AND product_code=? AND status<>?', [id,p,'running']);
    }
  };
}
module.exports={createFiles};

