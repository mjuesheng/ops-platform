const { crhRequest, getCrhHeaders } = require('../Service/utils/crh');

async function main() {
  const ids = process.argv.slice(2);
  if (ids.length === 0) {
    console.error('usage: node _debug_crh_state.js <pipeline_id> [pipeline_id...]');
    process.exit(1);
  }
  for (const id of ids) {
    try {
      // edit=false: 读取已保存(committed)状态，不改变任何数据
      const path = `/kong/ci_man/v1/tlx/pipeline/${id}/config?edit=false`;
      const r = await crhRequest('https://example.internal', { path, method: 'GET' });
      const body = r.data;
      if (body.code === 200 && body.success && body.data) {
        const d = body.data;
        const tasks = d.timed_tasks || [];
        console.log(`\n===== ${id} =====`);
        console.log(`is_active(CRH committed): ${d.is_active}`);
        console.log(`type: ${d.type}`);
        console.log(`name: ${d.name || ''}`);
        console.log(`timed_tasks count: ${tasks.length}`);
        if (tasks.length > 0) {
          tasks.forEach(t => console.log(`  - ${t.trigger_datetime?.trigger_time}  active=${t.is_active}  vars=${(t.variables||[]).map(v=>v.name+'='+v.value).join('|')}`));
        } else {
          console.log(`  (空: CRH 上该流水线定时任务为空)`);
        }
      } else {
        console.log(`\n===== ${id} =====`);
        console.log(`ERR code=${body.code} msg=${body.message}`);
      }
    } catch (e) {
      console.log(`\n===== ${id} =====`);
      console.log(`EXC: ${e.message}`);
    }
  }
}

main();