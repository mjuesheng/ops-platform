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
  // HCI 与 SCP 已合并为 HCI&SCP：旧 scp 归属与 SCP 资源归 hci；SKE_BUSINESS 资源归独立的 ske；CLUSTER 资源默认属 hci
  const current=await scope({query:async()=>[known]},{listResources:async()=>rows},'hci');
  assert.deepEqual(rows.filter(current.owns).map(r=>r._id),['one','other']);
  const alias=await scope({query:async()=>[known]},{listResources:async()=>rows},'scp');
  assert.deepEqual(rows.filter(alias.owns).map(r=>r._id),['one','other']);
  assert.equal(await current.ownsId('unknown'),false);
  assert.equal(await current.ownsId('missing'),false);
  assert.equal(await current.ownsId('one'),true);
  assert.equal(await current.ownsId('acg'),false);
  const acg=await scope({query:async()=>[known]},{listResources:async()=>rows},'acg');
  assert.deepEqual(rows.filter(acg.owns).map(r=>r._id),['acg']);
  const ske=await scope({query:async()=>[known]},{listResources:async()=>rows},'ske');
  assert.deepEqual(rows.filter(ske.owns).map(r=>r._id),['legacy']);
});
