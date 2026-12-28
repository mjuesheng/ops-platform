'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {ownerStopped,fail,text,uid,checkedFile,rows,transaction,target,randomUUID,createHash}=require('./common');
// uncertain 也属于终态：执行进程已经没了（回执恢复 / 起不来），只是结果要人工核对。
// 不放进来会导致 finished_at 永远不写 → 前端把「现在」当结束时间，耗时一直涨
// （曾出现「112 小时 23 分」这种明显不合理的数字），active_ip 也清不掉，
// reconcile() 还会每分钟把它当活跃任务再扫一遍。
const terminal=new Set(['succeeded','failed','cancelled','uncertain']);
function n(value){const out=Number(value);return Number.isFinite(out)?out:0;}
function pageNo(value){const out=Number(value);return Number.isSafeInteger(out)&&out>0?out:1;}
function pageSize(value){const out=Number(value);return Number.isSafeInteger(out)&&out>0&&out<=500?out:20;}
function batchStatusOf(row){
  const total=n(row.total), succeeded=n(row.succeeded), failed=n(row.failed), cancelled=n(row.cancelled), running=n(row.running), uncertain=n(row.uncertain);
  if(running) return 'running';
  if(uncertain) return succeeded?'partial':'failed';
  if(total&&succeeded===total) return 'succeeded';
  if(succeeded) return 'partial';
  if(total&&cancelled===total) return 'cancelled';
  return 'failed';
}
function batchView(row){
  const total=n(row.total), succeeded=n(row.succeeded), failed=n(row.failed), cancelled=n(row.cancelled), running=n(row.running), uncertain=n(row.uncertain);
  return {...row,total,succeeded,failed,cancelled,running,uncertain,dry_run:!!row.dry_run,status:batchStatusOf({total,succeeded,failed,cancelled,running,uncertain})};
}

async function stopGroup(pid) {
  if(!Number.isSafeInteger(pid)||pid<=1) return false;
  try {process.kill(-pid,'SIGTERM');return true;} catch {return false;}
}
async function readReceipt(logDir,id){
  try{return JSON.parse(await fs.promises.readFile(path.join(logDir,uid(id)+'.json'),'utf8'));}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
/**
 * 探测 ACG 控制台是否可用：只要 TLS 握手成功并拿到任意 HTTP 响应即视为可达。
 * 失败时给出可读原因（拒绝连接 / 超时 / 证书握手失败），供预检直接拒绝升级。
 */
function consoleProbe(host, ms = 8000) {
  const https = require('node:https');
  return new Promise(resolve => {
    let settled = false;
    let req = null;
    const done = v => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      try { req && req.destroy(); } catch {}
      resolve(v);
    };
    // 绝对截止时间：TLS 只握手不回包时靠 socket 超时会拖成两倍时长
    const deadline = setTimeout(() => done({ ok: false, reason: '连接或 TLS 握手超时' }), ms);
    try {
      req = https.request({ host, port: 443, path: '/xos/_login.html', method: 'GET',
        rejectUnauthorized: false, timeout: ms }, res => { res.resume(); done({ ok: true, status: res.statusCode }); });
    } catch (e) {
      done({ ok: false, reason: 'TLS 握手/连接失败（' + (e.code || e.message) + '）' });
      return;
    }
    req.on('timeout', () => done({ ok: false, reason: '连接或 TLS 握手超时' }));
    req.on('error', e => done({ ok: false, reason: e.code === 'ECONNREFUSED' ? '端口 443 拒绝连接'
      : (e.code === 'ETIMEDOUT' || e.code === 'ESOCKETTIMEDOUT' || e.code === 'ECONNRESET') ? '连接或 TLS 握手超时'
      : 'TLS 握手/连接失败（' + (e.code || e.message) + '）' }));
    req.end();
  });
}

/** 取执行日志最后几行，作为失败原因写进任务记录（否则 UI 只显示"失败"） */
async function lastLogTail(logDir, id) {
  try {
    const text = await fs.promises.readFile(path.join(logDir, id + '.log'), 'utf8');
    const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
    if (!lines.length) return '执行失败，日志为空';
    return ('执行失败：' + lines.slice(-2).join(' / ')).slice(0, 1000);
  } catch { return '执行失败，请打开执行日志查看原因'; }
}

function supervisedAcg({env,actor,username,password,legacyPassword,file,dry,logDir,id,pythonBin,script}) {
  fs.mkdirSync(logDir,{recursive:true,mode:0o700});
  const fd=fs.openSync(path.join(logDir,id+'.log'),'wx',0o600);
  const args=['-u',script,'--ip',env.cluster_ip,'--actor',actor,'--receipt',path.join(logDir,id+'.json')];
  if(username) args.push('--username',username);
  if(file) args.push('--file',file);
  if(dry) args.push('--dry-run');
  let child;
  try {child=spawn(pythonBin,args,{detached:true,windowsHide:true,stdio:['pipe',fd,fd]});}
  finally {fs.closeSync(fd);}
  const done=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
  child.stdin.on('error',()=>{});
  // 两个控制台口令分开传：新版（30991）用 password，旧版（/xos）用 legacy_password。
  // 由脚本按设备实际版本选用，避免旧口令被错用到新控制台。
  child.stdin.end(JSON.stringify({password,legacy_password:legacyPassword})+'\n');
  return {pid:child.pid,done:done.then(async result=>({...result,receipt:await readReceipt(logDir,id)})),stop:()=>stopGroup(child.pid)};
}
function createBatches({pool,external,dir,logDir,legacy,worker,launchAcg=supervisedAcg,ssh,pythonBin,script}){
  const processes=new Map(),waiting=[];
  let inFlight=0;
  function dispatch(){
    while(waiting.length && inFlight<3){
      const task=waiting.shift();
      inFlight++;
      void execute(task.batch,task.item,task.password).catch(e=>console.error('[platform-upgrade] 无法保存执行回执',e.code||e.name))
        .finally(()=>{inFlight--;dispatch();});
    }
  }
  async function update(id,status,message='',exitCode=null) {
    await pool.query(`UPDATE platform_upgrade_target SET status=?,message=?,active_ip=IF(?,NULL,active_ip),
      started_at=IF(? IN ('running','succeeded','failed','cancelled','uncertain') AND started_at IS NULL,NOW(),started_at),
      finished_at=IF(?,COALESCE(finished_at,NOW()),finished_at),exit_code=COALESCE(?,exit_code)
      WHERE id=? AND active_ip IS NOT NULL`,
      [status,message.slice(0,1024),terminal.has(status),status,terminal.has(status),exitCode,id]);
  }
  async function batch(p,id) {
    const [b]=await rows(pool,'SELECT * FROM platform_upgrade_batch WHERE id=? AND product_code=?',[uid(id),p]);
    if(!b) fail(404,'当前产品没有该升级批次'); return b;
  }
  async function packageRow(conn,p,id) {
    const [pkg]=await rows(conn,'SELECT * FROM platform_upgrade_package WHERE id=? AND product_code=? AND retired_at IS NULL',[uid(id),p]);
    if(!pkg) fail(404,'当前产品没有可用的升级包'); return pkg;
  }
  async function verify(item,p){
    const env=await target(pool,p,item.env_id);
    if(env.cluster_ip!==item.cluster_ip) fail(409,'环境地址已变化');
    const [row]=await rows(pool,'SELECT status FROM platform_upgrade_target WHERE id=?',[item.id]);
    if(!row || !['pending','starting'].includes(row.status)) fail(409,'任务已取消或已开始');
    return env;
  }
  async function architecture(p,env,file,auth) {
    const {archFamilyOf,packageArch}=await import('./arch.mjs');
    const [row]=await rows(pool,'SELECT collect_password,ssh_user,ssh_port FROM env_info WHERE id=? AND platform_product_code=?',[env.id,p]);
    const credential=row?.collect_password || auth?.password;
    if(!credential) fail(409,'请配置目标环境的 SSH 采集凭据');
    const sshUser=row?.ssh_user||auth?.ssh_user||'root', sshPort=row?.ssh_port||auth?.ssh_port||22;
    // SSH 连不上/认证失败与"命令跑通但架构认不出"要分开报：混成一句"未能核实设备架构"
    // 会把排查方向带偏（例如 22 端口拒连时，人会以为是包或环境架构登记错了）。
    let result;
    try {
      result=await ssh.execCommand(env.cluster_ip,sshUser,credential,'uname -m',sshPort,20000);
    } catch(e) {
      fail(409,'无法通过 SSH 连接目标环境 '+env.cluster_ip+':'+sshPort+'（'+sshUser+'）：'+(String(e.message||e).slice(0,200))+'。请先确认该环境 SSH 可用再发起升级');
    }
    if(result.code!==0){
      const reason=String(result.error||'').replace(/\s+/g,' ').trim().slice(0,200);
      fail(409,'无法通过 SSH 连接目标环境 '+env.cluster_ip+':'+sshPort+'（'+sshUser+'）：'+(reason||('ssh 退出码 '+result.code))+'。请先确认该环境 SSH 可用再发起升级');
    }
    const pkgArch=packageArch(file), hostArch=archFamilyOf(result.output||'');
    if(!hostArch) fail(409,'未能核实设备架构（uname -m 返回 '+String(result.output||'空').slice(0,60).replace(/\s+/g,' ')+'）');
    if(!pkgArch || pkgArch!==hostArch) fail(409,'实机架构与升级包不一致');
    if(p==='acg'){
      const consoleState=await consoleProbe(env.cluster_ip);
      if(!consoleState.ok) fail(409, '无法连接 ACG 控制台 https://'+env.cluster_ip+'/：'+consoleState.reason+'。请先确认该环境控制台服务可用（443/TLS）再发起升级');
    }
    return {cluster_ip:env.cluster_ip,host_arch:hostArch,package_arch:pkgArch};
  }
  async function precheck(p,input){
    if(p!=='acg') fail(400,'预检适用于 ACG 产品');
    if(!Number.isSafeInteger(input.env_id))fail(400,'请选择登记环境');
    const env=await target(pool,p,input.env_id);
    const file=await checkedFile(dir,await packageRow(pool,p,input.package_id));
    return architecture(p,env,file,null);
  }
  async function execute(b,item,password){
    let started=false;
    try{
      const env=await verify(item,b.product_code);
      const file=b.package_id?await checkedFile(dir,await packageRow(pool,b.product_code,b.package_id)):null;
      const auth=b.product_code==='acg'||b.dry_run?null:await external.hardwareDb.getClusterAuthInfo(env.cluster_ip);
      if(b.product_code==='acg'){
        const [acgRow]=await rows(pool,'SELECT acg_username,acg_password,front_password,collect_password FROM env_info WHERE id=? AND platform_product_code=?',[env.id,b.product_code]);
        const acgUser=acgRow?.acg_username || 'admin';
        // 三个口令各取各的，互不回落：
        //   collect_password -> 后台 SSH，脚本读 /var/xaasos/version 用
        //   acg_password     -> XASSOS 口令，3.2.0_P 之前走 /xos 控制台用
        //   front_password   -> 前端密码，3.2.0_P 起走 30991 平台控制台用（**默认取环境录入值**）
        // 升级表单传的 password 仅作临时覆盖（设备口令临时变更时用），日常不需要填。
        const newConsolePassword=password || acgRow?.front_password || '';
        const legacyConsolePassword=acgRow?.acg_password || '';
        if(!newConsolePassword && !legacyConsolePassword) fail(409,'该环境未登记控制台密码：请到「环境管理」补录「前端密码」（3.2.0_P 及以上走 30991 平台控制台）或「XASSOS 密码」（更低版本走 /xos 控制台）');
        if(!b.dry_run){
          await architecture(b.product_code,env,file,null);
        } else {
          const consoleState=await consoleProbe(env.cluster_ip);
          if(!consoleState.ok) fail(409, '无法连接 ACG 控制台 https://'+env.cluster_ip+'/：'+consoleState.reason+'。请先确认该环境控制台服务可用（443/TLS）再发起升级');
        }
        await verify(item,b.product_code);
        const [claimed]=await pool.query("UPDATE platform_upgrade_target SET status='starting' WHERE id=? AND status='pending'",[item.id]);
        if(!claimed.affectedRows) return;
        const job=launchAcg({env,actor:b.created_by,username:acgUser,password:newConsolePassword,legacyPassword:legacyConsolePassword,file,dry:!!b.dry_run,logDir,id:item.id,pythonBin,script});
        started=true;processes.set(item.id,job);
        const done=job.done.then(result=>({result}),error=>({error}));
        const [marked]=await pool.query("UPDATE platform_upgrade_target SET status='running',pid=?,started_at=COALESCE(started_at,NOW()) WHERE id=? AND status='starting'",[job.pid||null,item.id]);
        if(!marked.affectedRows) await job.stop();
        const {result,error}=await done;
        const [state]=await rows(pool,'SELECT status FROM platform_upgrade_target WHERE id=?',[item.id]);
        // An automation exit after the update step can leave device state uncertain.
        const noDeviceChange=error || b.dry_run || result?.receipt?.may_have_started===false;
        const status=result?.code===0 && result.receipt?.ok===true?'succeeded':
          !noDeviceChange?'uncertain':state?.status==='cancelling'?'cancelled':'failed';
        const failMessage = status==='uncertain' ? '执行流程中断，请核对设备上的升级结果'
          : status==='failed' ? await lastLogTail(logDir, item.id) : '';
        await update(item.id,status,failMessage,result?.code ?? null);
      } else {
        if(!auth?.password && !password) fail(409,'该环境未登记升级登录凭据');
        const [pkg]=await rows(pool,'SELECT version FROM platform_upgrade_package WHERE id=?',[b.package_id]);
        await legacy.launchManagedHci({clusterIp:env.cluster_ip,file,actor:b.created_by,version:pkg.version,product:b.product_code,
          username:auth?.productType==='hci_sec' || auth?.ssh_user==='sysadmin'?'sysadmin':'admin',password:password||auth.password,
          claim:async recordId=>{
            await verify(item,b.product_code);
            const [ok]=await pool.query("UPDATE platform_upgrade_target SET legacy_id=?,status='running' WHERE id=? AND status='pending'",[recordId,item.id]);
            if(!ok.affectedRows) fail(409,'升级目标已取消');
          }});
      }
    }catch(e){ await update(item.id,started?'uncertain':'failed',e.status?e.message:'启动或执行失败，请核对升级日志'); }
    finally{processes.delete(item.id);}
  }
  async function reconcile(p) {
    await pool.query(`UPDATE platform_upgrade_target t JOIN platform_upgrade_batch b ON b.id=t.batch_id
      JOIN upgrade_record r ON r.id=t.legacy_id SET t.status=CASE r.status
        WHEN 'completed' THEN 'succeeded' WHEN 'failed' THEN IF(t.status IN ('cancelling','uncertain'),'uncertain','failed')
        WHEN 'paused' THEN 'uncertain' WHEN 'interrupted' THEN 'awaiting_input' ELSE IF(t.status='cancelling','cancelling','running') END,
      t.message=LEFT(r.error_msg,1024), t.active_ip=IF(r.status='completed' OR (r.status='failed' AND t.status NOT IN ('cancelling','uncertain')),NULL,t.active_ip), t.finished_at=IF(r.status IN ('completed','failed'),COALESCE(t.finished_at,NOW()),t.finished_at)
      WHERE b.product_code=? AND t.active_ip IS NOT NULL`,[p]);
    const orphaned=await rows(pool,`SELECT t.*,b.dry_run FROM platform_upgrade_target t JOIN platform_upgrade_batch b ON t.batch_id=b.id
      WHERE b.product_code=? AND t.worker_id<>? AND t.active_ip IS NOT NULL AND t.legacy_id IS NULL`,[p,worker]);
    for(const t of orphaned){
      const info=await readReceipt(logDir,t.id);
      if(typeof info?.ok==='boolean'){
        await update(t.id,info.ok?'succeeded':t.dry_run || info.may_have_started===false?'failed':'uncertain','从持久执行回执恢复');
      }else if(ownerStopped(t.worker_id)){
        if(t.pid){
          try{process.kill(Number(t.pid),0);continue;}catch(e){if(e.code!=='ESRCH')continue;}
        }
        const hadNoEffect=t.status==='pending'||t.dry_run||info?.may_have_started===false;
        await update(t.id,hadNoEffect?'failed':'uncertain','原执行服务已停止，请核对设备状态与执行日志');
      }
    }
  }
  async function create(p,actor,input){
    const dry=input.dry_run===true;
    if(!['hci','scp','acg','ske'].includes(p)) fail(400,'当前产品没有注册升级执行器');
    if(dry&&p!=='acg') fail(400,'此产品不支持 ACG 演练');
    const key=uid(input.request_key),name=text(input.name,128,'批次名称');
    if(!Array.isArray(input.env_ids)||!input.env_ids.length||input.env_ids.length>200||
      !input.env_ids.every(n=>Number.isSafeInteger(n)&&n>0)) fail(400,'请选择 1 至 200 个登记环境');
    const ids=[...new Set(input.env_ids)].sort((a,b)=>a-b);
    const pkgId=input.package_id?uid(input.package_id):null;
    if(!pkgId&&!dry) fail(400,'请选择升级包');
    if(input.password!=null&&(typeof input.password!=='string'||input.password.length>512)) fail(400,'登录凭据无效');
    const fingerprint=createHash('sha256').update(JSON.stringify([name,ids,pkgId,dry])).digest('hex');
    const getPrior=async(conn)=>{
      const [hit]=await rows(conn,'SELECT id,input_sha FROM platform_upgrade_batch WHERE product_code=? AND created_by=? AND request_key=?',[p,actor,key]);
      if(hit&&hit.input_sha!==fingerprint) fail(409,'同一请求编号已用于不同的批次');
      return hit;
    };
    let result;
    try{
      result=await transaction(pool,async conn=>{
        const prior=await getPrior(conn);if(prior)return {id:prior.id,items:[]};
        if(pkgId) await packageRow(conn,p,pkgId);
        const id=randomUUID(),items=[];
        await conn.query('INSERT INTO platform_upgrade_batch(id,product_code,name,package_id,dry_run,request_key,input_sha,created_by) VALUES(?,?,?,?,?,?,?,?)',
          [id,p,name,pkgId,Number(dry),key,fingerprint,actor]);
        for(const envId of ids){
          const env=await target(conn,p,envId);
          const item={id:randomUUID(),env_id:envId,cluster_ip:env.cluster_ip};
          await conn.query("INSERT INTO platform_upgrade_target(id,batch_id,env_id,cluster_ip,active_ip,status,worker_id) VALUES(?,?,?,?,?,'pending',?)",
            [item.id,id,env.id,env.cluster_ip,env.cluster_ip,worker]);
          items.push(item);
        }
        return {id,items};
      });
    }catch(e){if(e.code!=='ER_DUP_ENTRY')throw e;const prior=await getPrior(pool);if(prior)return {id:prior.id};fail(409,'所选环境已有进行中的升级任务');}
    const b={id:result.id,product_code:p,package_id:pkgId,created_by:actor,dry_run:dry};
    // Bounded parallelism; start each target only after the batch transaction committed.
    for(const item of result.items)waiting.push({batch:b,item,password:input.password || ''});
    dispatch();
    return {id:result.id};
  }
  async function detail(p,id){
    const b=await batch(p,id);await reconcile(p);
    const targets=await rows(pool,'SELECT id,env_id,cluster_ip,status,legacy_id,message,updated_at FROM platform_upgrade_target WHERE batch_id=? ORDER BY env_id',[b.id]);
    return {...b,targets};
  }
  async function cancel(p,id,targetId=null){
    const b=await detail(p,id);
    if(targetId && !b.targets.some(t=>t.id===targetId))fail(404,'当前批次没有该目标');
    for(const t of b.targets){
      if(targetId && t.id!==targetId)continue;
      if(terminal.has(t.status))continue;
      if(t.status==='pending'){
        const [pending]=await pool.query("UPDATE platform_upgrade_target SET status='cancelled',active_ip=NULL,finished_at=COALESCE(finished_at,NOW()) WHERE id=? AND status='pending'",[t.id]);
        if(pending.affectedRows)continue;
      }
      if(t.status==='uncertain')continue;
      const [changed]=await pool.query("UPDATE platform_upgrade_target SET status='cancelling' WHERE id=? AND active_ip IS NOT NULL",[t.id]);
      if(!changed.affectedRows)continue;
      const job=processes.get(t.id);
      const sent=job?await job.stop():t.legacy_id?legacy.cancelManagedHci(t.legacy_id):false;
      if(!sent) await update(t.id,'uncertain','未取得停止回执，请在设备和原执行实例核对');
    }
    return detail(p,id);
  }
  async function logs(p,id){
    const [t]=await rows(pool,'SELECT t.id,t.legacy_id,t.message,t.status FROM platform_upgrade_target t JOIN platform_upgrade_batch b ON b.id=t.batch_id WHERE t.id=? AND b.product_code=?',[uid(id),p]);
    if(!t) fail(404,'未找到升级目标');
    if(t.legacy_id){
      const [r]=await rows(pool,'SELECT RIGHT(log_content,120000) AS log,interrupt_step,interrupt_reason,status FROM upgrade_record WHERE id=?',[t.legacy_id]);
      return {log:r?.log||t.message||'',status:t.status,legacy_id:t.legacy_id,interrupt_step:r?.interrupt_step,interrupt_reason:r?.interrupt_reason};
    }
    let handle;
    try{handle=await fs.promises.open(path.join(logDir,t.id+'.log'),'r');const size=(await handle.stat()).size, n=Math.min(size,120000);
      const buffer=Buffer.alloc(n);await handle.read(buffer,0,n,size-n);return {log:buffer.toString('utf8'),status:t.status};
    }catch(e){if(e.code==='ENOENT')return {log:t.message||'',status:t.status};throw e;}finally{await handle?.close();}
  }
  async function resolve(p,actor,id,input){
    if(!terminal.has(input.status)) fail(400,'请选择核实后的完成状态');
    const note=text(input.evidence,760,'核对记录');
    await reconcile(p);
    const [item]=await rows(pool,'SELECT t.* FROM platform_upgrade_target t JOIN platform_upgrade_batch b ON b.id=t.batch_id WHERE t.id=? AND b.product_code=?',[uid(id),p]);
    if(!item) fail(404,'未找到升级目标');
    if(item.status!=='uncertain' || processes.has(id)) fail(409,'仅可核对已中断且执行器已停止的目标');
    if(item.legacy_id){
      const [record]=await rows(pool,'SELECT status FROM upgrade_record WHERE id=?',[item.legacy_id]);
      if(record && ['running','interrupted'].includes(record.status))fail(409,'原升级执行器尚未退出');
    }
    if(item.pid) {
      const host=String(item.worker_id).split('/')[0];
      if(host===require('node:os').hostname().slice(0,100)){
        try {process.kill(Number(item.pid),0);fail(409,'设备控制台执行进程尚未退出');}
        catch(e){if(e.code!=='ESRCH')throw e;}
      }
    }
    const [result]=await pool.query("UPDATE platform_upgrade_target SET status=?,message=?,active_ip=NULL,finished_at=COALESCE(finished_at,NOW()) WHERE id=? AND status='uncertain'",[input.status,'人工核对 '+actor+'：'+note,id]);
    if(!result.affectedRows)fail(409,'任务状态已变化');
  }
  async function records(p,page=1) {
    if(!Number.isSafeInteger(page)||page<1||page>1000000)fail(400,'页码无效');
    return rows(pool,`SELECT t.id,t.batch_id,t.cluster_ip,t.status,t.message,t.updated_at,b.name,b.dry_run
      FROM platform_upgrade_target t JOIN platform_upgrade_batch b ON b.id=t.batch_id
      WHERE b.product_code=? ORDER BY t.updated_at DESC,t.id DESC LIMIT 50 OFFSET ?`,[p,(page-1)*50]);
  }
  async function acgList(p,query={}) {
    await reconcile(p);
    const items=(await rows(pool,`SELECT b.id,b.name,b.package_id,b.dry_run,b.created_by,b.created_at,p.filename file_name,p.version package_version,
      COUNT(t.id) total,SUM(t.status='succeeded') succeeded,SUM(t.status IN ('failed','uncertain')) failed,
      SUM(t.status='cancelled') cancelled,SUM(t.status IN ('pending','starting','running','cancelling')) running,
      SUM(t.status='uncertain') uncertain,MIN(t.started_at) started_at,MAX(t.finished_at) finished_at
      FROM platform_upgrade_batch b LEFT JOIN platform_upgrade_target t ON t.batch_id=b.id
      LEFT JOIN platform_upgrade_package p ON p.id=b.package_id WHERE b.product_code=?
      GROUP BY b.id ORDER BY b.created_at DESC,b.id DESC`,[p])).map(batchView);
    const status=typeof query.status==='string'?query.status.trim():'';
    const filtered=status?items.filter(item=>item.status===status):items;
    const page=pageNo(query.page),size=pageSize(query.page_size),start=(page-1)*size;
    return {items:filtered.slice(start,start+size),total:filtered.length,page,page_size:size};
  }
  async function acgDetail(p,id) {
    const b=await batch(p,id);await reconcile(p);
    const [pkg]=b.package_id?await rows(pool,'SELECT filename,version FROM platform_upgrade_package WHERE id=?',[b.package_id]):[];
    const targets=await rows(pool,`SELECT t.id,t.env_id,COALESCE(e.env_key,t.cluster_ip) env_key,t.cluster_ip,t.status,t.message,
      t.started_at,t.finished_at,t.exit_code,t.updated_at FROM platform_upgrade_target t
      LEFT JOIN env_info e ON e.id=t.env_id WHERE t.batch_id=? ORDER BY t.env_id`,[b.id]);
    const view=batchView({...b,file_name:pkg?.filename||null,package_version:pkg?.version||null,total:targets.length,
      succeeded:targets.filter(t=>t.status==='succeeded').length,failed:targets.filter(t=>t.status==='failed').length,
      cancelled:targets.filter(t=>t.status==='cancelled').length,running:targets.filter(t=>['pending','starting','running','cancelling'].includes(t.status)).length,
      uncertain:targets.filter(t=>t.status==='uncertain').length,started_at:targets.map(t=>t.started_at).filter(Boolean).sort()[0]||null,
      finished_at:targets.map(t=>t.finished_at).filter(Boolean).sort().at(-1)||null});
    if(view.file_name){const {packageArch}=await import('./arch.mjs');view.arch=packageArch(view.file_name);}
    return {...view,targets:targets.map(t=>({...t,error:t.message,dry_run:!!b.dry_run,file_name:pkg?.filename||null}))};
  }
  async function acgJob(p,id) {
    const [row]=await rows(pool,`SELECT t.id,t.batch_id,t.env_id,COALESCE(e.env_key,t.cluster_ip) env_key,t.cluster_ip,t.status,t.message,
      t.started_at,t.finished_at,t.exit_code,t.created_at,b.name batch_name,b.dry_run,b.created_by,b.created_at batch_created_at,
      p.filename file_name,p.version package_version FROM platform_upgrade_target t
      JOIN platform_upgrade_batch b ON b.id=t.batch_id LEFT JOIN env_info e ON e.id=t.env_id
      LEFT JOIN platform_upgrade_package p ON p.id=b.package_id WHERE t.id=? AND b.product_code=?`,[uid(id),p]);
    if(!row) fail(404,'未找到升级作业');
    const result=await logs(p,id);
    let arch=null;if(row.file_name){const {packageArch}=await import('./arch.mjs');arch=packageArch(row.file_name);}
    return {id:row.id,env_key:row.env_key,cluster_ip:row.cluster_ip,url:'https://'+row.cluster_ip,file:row.file_name,file_name:row.file_name,
      package_version:row.package_version,arch,dry_run:!!row.dry_run,status:row.status,log:result.log,error:row.message,exit_code:row.exit_code,
      batch_id:row.batch_id,batch_name:row.batch_name,created_by:row.created_by,created_at:row.created_at||row.batch_created_at,started_at:row.started_at,finished_at:row.finished_at};
  }
  async function acgCancelJob(p,id) {
    const [row]=await rows(pool,'SELECT t.batch_id FROM platform_upgrade_target t JOIN platform_upgrade_batch b ON b.id=t.batch_id WHERE t.id=? AND b.product_code=?',[uid(id),p]);
    if(!row) fail(404,'未找到升级作业');
    await cancel(p,row.batch_id,uid(id));
    return acgJob(p,id);
  }
  async function acgRecords(p,query={}) {
    const page=pageNo(query.page),size=pageSize(query.page_size),filter=typeof query.env_key==='string'?query.env_key.trim():'';
    const params=[p],where=["b.product_code=?"];
    if(filter){where.push('(e.env_key LIKE ? OR t.cluster_ip LIKE ?)');params.push('%'+filter+'%','%'+filter+'%');}
    const join='FROM platform_upgrade_target t JOIN platform_upgrade_batch b ON b.id=t.batch_id LEFT JOIN env_info e ON e.id=t.env_id LEFT JOIN platform_upgrade_package p ON p.id=b.package_id';
    const [countRow]=await rows(pool,`SELECT COUNT(*) total ${join} WHERE ${where.join(' AND ')}`,params);
    const items=await rows(pool,`SELECT t.id,t.batch_id,COALESCE(e.env_key,t.cluster_ip) env_key,t.cluster_ip,t.status,t.message,
      t.created_at,t.started_at,t.finished_at,t.exit_code,b.name batch_name,b.dry_run,b.created_by,p.filename file_name,p.version package_version
      ${join} WHERE ${where.join(' AND ')} ORDER BY t.created_at DESC,t.id DESC LIMIT ? OFFSET ?`,[...params,size,(page-1)*size]);
    return {items:items.map(row=>({...row,dry_run:!!row.dry_run,error:row.message})),total:n(countRow?.total),page,page_size:size};
  }
  return {create,detail,cancel,logs,reconcile,resolve,precheck,records,acgList,acgDetail,acgJob,acgCancelJob,acgRecords,
    async list(p){await reconcile(p);return rows(pool,`SELECT b.id,b.name,b.dry_run,b.created_at,COUNT(t.id) total,
      SUM(t.status='succeeded') succeeded,SUM(t.status='failed') failed,SUM(t.status='cancelled') cancelled,
      SUM(t.active_ip IS NOT NULL) active,SUM(t.status='uncertain') attention FROM platform_upgrade_batch b LEFT JOIN platform_upgrade_target t ON t.batch_id=b.id
      WHERE b.product_code=? GROUP BY b.id ORDER BY b.created_at DESC,b.id DESC LIMIT 200`,[p]);}
  };
}
module.exports={createBatches,supervisedAcg};

