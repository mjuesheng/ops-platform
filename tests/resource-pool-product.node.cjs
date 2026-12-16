'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {scope}=require('../Service/dfx_platform/resource_pool/product');
test('资源池列表和操作目标共同校验本地归属、远端类别和精确 ID',async()=>{
  const known=[{cluster_ip:'192.0.2.8',platform_product_code:'scp'},{cluster_ip:'192.0.2.7',platform_product_code:null}];
  const rows=[{_id:'one',category:'SCP',descriptor:{ip:'192.0.2.8'}},
              {_id:'unknown',category:'SCP',descriptor:{ip:'192.0.2.7'}},
              {_id:'other',category:'CLUSTER',descriptor:{}},
              {_id:'legacy',category:'RESOURCE',descriptor:{product:'SKE_BUSINESS'}},
              {_id:'acg',category:'RESOURCE',descriptor:{product:'ACG'}}];
  const current=await scope({query:async()=>[known]},{listResources:async()=>rows},'scp');
  assert.deepEqual(rows.filter(current.owns).map(r=>r._id),['one','legacy']);
  assert.equal(await current.ownsId('other'),false);
  assert.equal(await current.ownsId('unknown'),false);
  assert.equal(await current.ownsId('missing'),false);
  assert.equal(await current.ownsId('one'),true);
});