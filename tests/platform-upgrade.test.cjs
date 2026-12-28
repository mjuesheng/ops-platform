'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {randomUUID,createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const express=require('express');
const request=require('supertest');
const {createRouter}=require('../Service/api_server/modules/platform-upgrade');
const {checkedFile}=require('../Service/api_server/modules/platform-upgrade/common');
const root=path.resolve(__dirname,'..');

// SQLite exercises transactions, constraints and SQL filtering locally. Translate the MySQL JOIN UPDATE separately.
function fixturePool() {
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE env_info(id INTEGER PRIMARY KEY,env_key TEXT,cluster_ip TEXT,arch TEXT,platform_product_code TEXT,collect_password TEXT,ssh_user TEXT,ssh_port INTEGER,acg_username TEXT,acg_password TEXT,front_password TEXT);
    CREATE TABLE upgrade_record(id INTEGER PRIMARY KEY,cluster_ip TEXT,product TEXT,upgrade_file TEXT,product_version TEXT,status TEXT,start_time TEXT,end_time TEXT,error_msg TEXT,log_content TEXT,interrupt_step TEXT,interrupt_reason TEXT);
    CREATE TABLE platform_upgrade_package(id TEXT PRIMARY KEY,product_code TEXT,filename TEXT,version TEXT,sha256 TEXT,size_bytes INTEGER,created_by TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,retired_at TEXT);
    CREATE TABLE platform_upgrade_batch(id TEXT PRIMARY KEY,product_code TEXT,name TEXT,package_id TEXT,dry_run INTEGER,request_key TEXT,input_sha TEXT,created_by TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,UNIQUE(product_code,created_by,request_key));
    CREATE TABLE platform_upgrade_target(id TEXT PRIMARY KEY,batch_id TEXT,env_id INTEGER,cluster_ip TEXT,active_ip TEXT UNIQUE,legacy_id INTEGER,status TEXT,message TEXT,pid INTEGER,worker_id TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP,started_at TEXT,finished_at TEXT,exit_code INTEGER,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE platform_upgrade_download(id TEXT PRIMARY KEY,product_code TEXT,url TEXT,filename TEXT,target_path TEXT,arch TEXT,active_file TEXT UNIQUE,status TEXT,bytes_done INTEGER DEFAULT 0,total_bytes INTEGER,message TEXT,created_by TEXT,worker_id TEXT,published_sha TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO env_info(id,env_key,cluster_ip,arch,platform_product_code,collect_password,ssh_user,ssh_port,acg_username,acg_password,front_password) VALUES
      (1,'cluster-192.0.2.1','192.0.2.1','x86_64','acg','fixture','admin',22,'admin','xos','front'),
      (2,'cluster-192.0.2.2','192.0.2.2','x86_64','hci','fixture','admin',22,NULL,NULL,NULL),
      (3,'cluster-192.0.2.3','192.0.2.3','x86_64','acg','fixture','admin',22,'admin','xos','front'),
      (4,'cluster-192.0.2.4','192.0.2.4','x86_64',NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    INSERT INTO upgrade_record(id,cluster_ip,status) VALUES(9,'192.0.2.1','completed'),(10,'192.0.2.2','completed');
    INSERT INTO upgrade_record(id,cluster_ip,product,status) VALUES(11,'192.0.2.1','hci_sec','completed'),(12,'192.0.2.4','ske_business','completed');`);
  const pool={
    db,async query(sql,values=[]){
      try{
        const args=(Array.isArray(values)?values:[values]).map(v=>typeof v==='boolean'?Number(v):v);
        if(sql.includes('JOIN upgrade_record r ON r.id=t.legacy_id SET')){
          for(const t of db.prepare('SELECT t.id,r.status,r.error_msg FROM platform_upgrade_target t JOIN platform_upgrade_batch b ON b.id=t.batch_id JOIN upgrade_record r ON r.id=t.legacy_id WHERE b.product_code=? AND t.active_ip IS NOT NULL').all(...args)) {
            const status={completed:'succeeded',failed:'failed',running:'running',interrupted:'awaiting_input'}[t.status];
            db.prepare('UPDATE platform_upgrade_target SET status=?,message=?,active_ip=iif(?,NULL,active_ip) WHERE id=?').run(status,t.error_msg,Number(['failed','succeeded'].includes(status)),t.id);
          }
          return [{affectedRows:1}];
        }
        const stmt=db.prepare(sql.replace(/\bIF\(/gi,'iif(').replace(/GREATEST\(/gi,'max(').replace(/NOW\(\)/gi,'CURRENT_TIMESTAMP').replace(/RIGHT\((r\.)?log_content,120000\)/gi,'substr($1log_content,-120000)'));
        if(/^\s*SELECT/i.test(sql))return [stmt.all(...args)];
        return [{affectedRows:stmt.run(...args).changes}];
      }catch(e){if(e.errcode===2067)e.code='ER_DUP_ENTRY';throw e;}
    },
    async getConnection(){return {...pool,beginTransaction:()=>db.exec('BEGIN'),commit:()=>db.exec('COMMIT'),rollback:()=>db.exec('ROLLBACK'),release(){}};}
  };return pool;
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn) {for(let n=0;n<100;n++){const v=await fn();if(v)return v;await delay(20);}assert.fail('fixture timed out');}
async function listen(server){await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});return 'http://127.0.0.1:'+server.address().port;}
async function mysqlFixture(t,port){
  const mysql=require('mysql2/promise');
  const login={host:'127.0.0.1',port:Number(port),user:process.env.OPS_UPGRADE_TEST_MYSQL_USER||'root',password:process.env.OPS_UPGRADE_TEST_MYSQL_PASSWORD||''};
  const name='test_platform_upgrade_'+randomUUID().replaceAll('-','');
  const admin=await mysql.createConnection(login);
  await admin.query('CREATE DATABASE '+name+' CHARACTER SET utf8mb4');
  const pool=mysql.createPool({...login,database:name,connectionLimit:8});
  t.after(async()=>{await pool.end();await admin.query('DROP DATABASE '+name);await admin.end();});
  await pool.query('CREATE TABLE env_info(id INTEGER PRIMARY KEY,env_key VARCHAR(64),cluster_ip VARCHAR(64),arch VARCHAR(16),platform_product_code VARCHAR(64),collect_password TEXT,ssh_user VARCHAR(64),ssh_port INT,acg_username VARCHAR(64),acg_password VARCHAR(128),front_password VARCHAR(128))');
  await pool.query('CREATE TABLE upgrade_record(id INTEGER PRIMARY KEY,cluster_ip VARCHAR(64),product VARCHAR(64),upgrade_file TEXT,product_version TEXT,status VARCHAR(24),start_time DATETIME,end_time DATETIME,error_msg TEXT,log_content TEXT,interrupt_step TEXT,interrupt_reason TEXT)');
  for(const name of ['20261123_120000_platform_upgrade.sql','20261125_190000_platform_upgrade_target_timestamps.sql','20261125_200000_platform_upgrade_download_parity.sql']) {
    const source=await fs.readFile(path.join(root,'database/migrations',name),'utf8');
    for(const statement of source.split(';').map(s=>s.trim()).filter(Boolean))await pool.query(statement);
  }
  await pool.query(`INSERT INTO env_info(id,env_key,cluster_ip,arch,platform_product_code,collect_password,ssh_user,ssh_port,acg_username,acg_password,front_password) VALUES
    (1,'cluster-192.0.2.1','192.0.2.1','x86_64','acg','fixture','admin',22,'admin','xos','front'),
    (2,'cluster-192.0.2.2','192.0.2.2','x86_64','hci','fixture','admin',22,NULL,NULL,NULL),
    (3,'cluster-192.0.2.3','192.0.2.3','x86_64','acg','fixture','admin',22,'admin','xos','front'),
    (4,'cluster-192.0.2.4','192.0.2.4','x86_64',NULL,NULL,NULL,NULL,NULL,NULL,NULL)`);
  await pool.query("INSERT INTO upgrade_record(id,cluster_ip,status) VALUES(9,'192.0.2.1','completed'),(10,'192.0.2.2','completed')");
  await pool.query("INSERT INTO upgrade_record(id,cluster_ip,product,status) VALUES(11,'192.0.2.1','hci_sec','completed'),(12,'192.0.2.4','ske_business','completed')");
  return pool;
}
function close(server){server.closeAllConnections?.();return new Promise(r=>server.close(r));}

test('scoped upgrade API, execution receipts, cancellation and real ranged local downloads',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ops-upgrade-test-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const pool=process.env.OPS_UPGRADE_TEST_MYSQL_PORT?await mysqlFixture(t,process.env.OPS_UPGRADE_TEST_MYSQL_PORT):fixturePool();
  if(pool.db)t.after(()=>pool.db.close());
  // ACG 预检/演练会探测 https://<环境IP>/xos/_login.html；测试夹具环境为文档保留地址，这里直接返回可达。
  const https=require('node:https');
  const {EventEmitter}=require('node:events');
  const originalHttpsRequest=https.request;
  https.request=function(options,callback){
    if(options && typeof options.host==='string' && /^192\.0\.2\.\d+$/.test(options.host)){
      const req=new EventEmitter();
      req.destroy=()=>{};
      req.end=()=>{setImmediate(()=>{const res=new EventEmitter();res.statusCode=200;res.resume=()=>{};callback(res);});};
      return req;
    }
    return originalHttpsRequest.apply(this,arguments);
  };
  t.after(()=>{https.request=originalHttpsRequest;});
  const blob=Buffer.alloc(5*1024*1024,47);
  const hash=createHash('sha256').update(blob).digest('hex');
  let ranges=0;
  const depot=http.createServer((req,res)=>{
    if(req.url==='/redirect.bin'){res.writeHead(302,{Location:'http://example.invalid/file.bin'});res.end();return;}
    const headers={'Content-Length':blob.length,'Accept-Ranges':'bytes',ETag:'"fixture"'};
    if(req.method==='HEAD'){res.writeHead(200,headers);res.end();return;}
    const match=/bytes=(\d+)-(\d+)/.exec(req.headers.range||'');
    if(match){const start=Number(match[1]),end=Number(match[2]);ranges++;res.writeHead(206,{...headers,'Content-Length':end-start+1,'Content-Range':'bytes '+start+'-'+end+'/'+blob.length});res.end(blob.subarray(start,end+1));}
    else{res.writeHead(200,headers);res.end(blob);}
  });
  const origin=await listen(depot);t.after(()=>close(depot));
  let hold=false,stopCount=0,arch='x86_64',runs=0,legacyLaunches=0;
  const app=express();app.use(express.json());
  app.use((req,res,next)=>{req.productCode=req.get('x-platform-product');const role=req.get('x-test-role');if(role)req.platformActor={id:'dev1',role};next();});
  app.use('/api/platform-upgrade',createRouter({pool,dir,logDir:dir,sourceOrigins:[origin],
    external:{hardwareDb:{async getClusterAuthInfo(){return {password:'fixture'};}}},
    ssh:{async execCommand(ip,user,pw,cmd){assert.equal(cmd,'uname -m');return {code:0,output:arch};}},
    legacy:{async launchManagedHci(args){legacyLaunches++;await pool.query('INSERT INTO upgrade_record(id,cluster_ip,status) VALUES(?,?,?)',[30,args.clusterIp,'running']);await args.claim(30);await pool.query("UPDATE upgrade_record SET status='completed' WHERE id=30");},cancelManagedHci:()=>false},
    launchAcg(){runs++;let resolve;const done=hold?new Promise(r=>resolve=r):Promise.resolve({code:0,receipt:{ok:true}});return {done,stop(){stopCount++;resolve?.({code:null});return true;}};}
  }));
  const api=(method,url,role='operator',product='acg')=>{
    let op=request(app)[method]('/api/platform-upgrade'+url);
    if(role)op.set('x-test-role',role);if(product)op.set('x-platform-product',product);return op;
  };
  app.use(express.static(path.join(root,'Web_UI')));
  app.get('/',(_req,res)=>res.sendFile(path.join(root,'Web_UI/app.html')));
  app.get('/api/platform-products',(_req,res)=>res.json({items:[{code:'acg',name:'ACG'}]}));
  app.get('/api/auth/userinfo',(_req,res)=>res.json({success:true,data:{name:'test'}}));
  // Mount the actual original router against the same fixture; keep its logs, package paths and jobs local.
  const config=require('../config');
  const logger=require('../Service/utils/logger');
  t.mock.method(config,'loadUpgradePkgConfig',()=>({upgrade_pkg:{mount_path:dir}}));
  t.mock.method(logger,'createLogger',()=>({info(){},error(){},warn(){},debug(){}}));
  const original=require('../Service/dfx_platform/upgrade');
  const schedule=global.setInterval;
  let timer;
  try{
    global.setInterval=(fn,ms)=>{timer=schedule(fn,ms);timer.unref();return timer;};
    original.init(pool,{hardwareDb:{async getClusterInfo(){throw Error('outside fixture');}}});
  }finally{global.setInterval=schedule;}
  t.after(()=>clearInterval(timer));app.use(original.router);
  const old=(method,url,p)=>{const call=request(app)[method]('/api/upgrade'+url);if(p)call.set('x-platform-product',p);return call;};
  const scopedHistory=(await old('get','/records?clusterIp=192.0.2.1','hci').expect(200)).body.records;
  assert.deepEqual(scopedHistory.map(r=>r.id),[11]);
  assert.equal((await old('get','/records').expect(200)).body.records.length,4);
  await old('get','/status/11','acg').expect(404);await old('get','/status/11','hci').expect(200);
  await old('post','/pause','acg').send({recordId:11}).expect(404);
  await old('get','/auth-info?clusterIp=192.0.2.2','acg').expect(404);
  await old('post','/start','acg').send({clusterIp:'192.0.2.2',upgrade_file:'legacy.pkg'}).expect(404);
  await api('get','/history/11/log','viewer','acg').expect(404);
  await api('get','/history/11/log','viewer','hci').expect(200);
  await api('get','/overview',null).expect(401);
  await api('get','/overview','viewer',null).expect(400);
  await api('post','/packages','viewer').send({}).expect(403);
  const overview=(await api('get','/overview').expect(200)).body.data;
  assert.deepEqual(overview.environments.map(e=>e.id),[1,3]);assert.deepEqual(overview.history.map(e=>e.id),[9]);
  assert.deepEqual((await api('get','/overview','viewer','hci')).body.data.history.map(e=>e.id),[11,10]);
  assert.deepEqual((await api('get','/overview','viewer','ske')).body.data.history.map(e=>e.id),[12]);
  await fs.writeFile(path.join(dir,'sample_x86_64.bin'),'first');await fs.writeFile(path.join(dir,'legacy.pkg'),'legacy');
  await api('post','/packages').send({version:'test',filename:'../wrong.bin'}).expect(400);
  const skePkg=(await api('post','/packages','operator','ske').send({version:'test',filename:'legacy.pkg'}).expect(200)).body.data.id;
  const skeMissing=await api('post','/batches','operator','ske').send({request_key:randomUUID(),name:'ske group',env_ids:[999],package_id:skePkg}).expect(404);
  assert.equal(skeMissing.body.msg,'当前产品没有该目标环境');
  const pkg=(await api('post','/packages').send({version:'test',filename:'sample_x86_64.bin'}).expect(200)).body.data;
  const inventory=(await api('get','/overview').expect(200)).body.data;
  assert.equal(inventory.catalog.find(item=>item.id===pkg.id).arch,'x86');
  await api('post','/precheck').send({env_id:1,package_id:pkg.id}).expect(200);
  arch='aarch64';await api('post','/precheck').send({env_id:1,package_id:pkg.id}).expect(409);arch='x86_64';
  const body={request_key:randomUUID(),name:'group 1',env_ids:[1],package_id:pkg.id};
  await api('post','/batches').send({...body,env_ids:[2]}).expect(404);
  const batch=(await api('post','/batches').send(body).expect(200)).body.data.id;
  assert.equal((await api('post','/batches').send(body)).body.data.id,batch);
  await api('post','/batches').send({...body,name:'different'}).expect(409);
  await api('get','/batches/'+batch,'viewer','hci').expect(404);
  const done=await until(async()=>{const t=(await api('get','/batches/'+batch)).body.data.targets[0];return t.status==='succeeded'&&t;});
  assert.equal(runs,1);await api('get','/targets/'+done.id+'/log','viewer','hci').expect(404);
  hold=true;const dry=(await api('post','/batches').send({request_key:randomUUID(),name:'dry',env_ids:[1],dry_run:true}).expect(200)).body.data.id;
  await until(async()=>(await api('get','/batches/'+dry)).body.data.targets[0].status==='running');
  await api('post','/batches').send({request_key:randomUUID(),name:'overlap',env_ids:[1],dry_run:true}).expect(409);
  await api('post','/batches/'+dry+'/cancel').send({}).expect(200);
  await until(async()=>(await api('get','/batches/'+dry)).body.data.targets[0].status==='cancelled');assert.equal(stopCount,1);
  const hci=(await api('post','/packages','operator','hci').send({version:'old',filename:'legacy.pkg'}).expect(200)).body.data.id;
  const generic=(await api('post','/batches','operator','hci').send({...body,request_key:randomUUID(),package_id:hci,env_ids:[2]}).expect(200)).body.data.id;
  await api('post','/batches/'+generic+'/cancel','operator','hci').send({}).expect(403);
  await until(async()=>(await api('get','/batches/'+generic,'viewer','hci')).body.data.targets[0].status==='succeeded');assert.equal(legacyLaunches,1);
  await api('post','/downloads').send({url:'https://example.invalid/x86.bin'}).expect(400);
  const download=(await api('post','/downloads').send({url:origin+'/new_x86.bin',segments:3}).expect(200)).body.data.id;
  await until(async()=>(await api('get','/overview')).body.data.downloads.find(d=>d.id===download)?.status==='succeeded');
  assert.ok(ranges>=2);assert.equal(createHash('sha256').update(await fs.readFile(path.join(dir,'new_x86.bin'))).digest('hex'),hash);
  await api('delete','/downloads/'+download,'operator').expect(403);
  await api('delete','/downloads/'+download,'admin','hci').expect(404);
  await api('delete','/downloads/'+download,'admin').expect(200);await assert.rejects(()=>fs.stat(path.join(dir,'new_x86.bin')));
  await fs.writeFile(path.join(dir,'sample_x86_64.bin'),'other');
  await assert.rejects(()=>checkedFile(dir,{filename:'sample_x86_64.bin',size_bytes:5,sha256:pkg.sha256}),{status:409});
  const r=await api('get','/records','viewer').expect(200);assert.equal(r.body.data.length,2);
  if(process.env.OPS_UPGRADE_TEST_BROWSER){
    const browser=await require('playwright').chromium.launch({executablePath:process.env.OPS_UPGRADE_TEST_BROWSER,headless:true,args:['--disable-gpu']});
    t.after(()=>browser.close());const web=app.listen(0,'127.0.0.1');await new Promise(resolve=>web.once('listening',resolve));t.after(()=>close(web));
    const page=await browser.newPage({extraHTTPHeaders:{'x-test-role':'admin'}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const base='http://127.0.0.1:'+web.address().port;
    await page.goto(base+'/?platform_product=acg#/upgrades');
    const center=page.locator('#page-upgrades');
    await center.getByRole('button',{name:'新建批次'}).click();
    await center.getByRole('checkbox',{name:'192.0.2.1',exact:true}).waitFor();
    assert.equal(await center.getByRole('checkbox',{name:'192.0.2.2',exact:true}).count(),0);

    await page.goto(base+'/?platform_product=acg#/upgrades?tab=create&env=192.0.2.1');
    const target=center.getByRole('checkbox',{name:'192.0.2.1',exact:true});
    await target.waitFor();
    assert.equal(await target.isChecked(),true);
    await center.getByRole('button',{name:'升级记录',exact:true}).click();
    await center.getByRole('heading',{name:'原平台升级记录'}).waitFor();
    await center.getByRole('button',{name:'升级包',exact:true}).click();
    await center.getByText('sample_x86_64.bin').waitFor();
    await center.getByRole('button',{name:'升级批次',exact:true}).click();
    await center.getByRole('row').filter({hasText:'group 1'}).getByRole('button',{name:'查看'}).click();
    await center.getByRole('button',{name:'日志',exact:true}).click();
    await center.getByRole('heading',{name:'目标执行日志'}).waitFor();
    await page.reload();
    await center.getByRole('heading',{name:'目标执行日志'}).waitFor();
    await center.getByRole('button',{name:'返回',exact:true}).click();
    await center.getByRole('heading',{name:'group 1'}).waitFor();
    assert.deepEqual(errors,[]);
  }
});

