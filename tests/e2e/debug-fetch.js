// 模拟前端 fetch，看实际响应内容
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

(async () => {
  const API_BASE = 'http://127.0.0.1';
  const filter = { category: 'RESOURCE', 'descriptor.product': 'hci' };
  const url = `${API_BASE}/api/resource-pool/list?filter=${encodeURIComponent(JSON.stringify(filter))}`;
  console.log('==== 1. 模拟前端 fetch URL ====');
  console.log(url);

  console.log('\n==== 2. 发起 fetch ====');
  try {
    const res = await fetch(url, { timeout: 30000 });
    console.log('status:', res.status);
    console.log('content-type:', res.headers.get('content-type'));
    console.log('ok:', res.ok);

    const text = await res.text();
    console.log('\n==== 3. 响应 body 前 300 字符 ====');
    console.log(text.substring(0, 300));
    console.log('\nbody 长度:', text.length);

    if (text.startsWith('<')) {
      console.log('\n[警告] 响应是 HTML，正是 "Unexpected token <" 的根因！');
    }

    console.log('\n==== 4. 尝试 .json() 解析 ====');
    try {
      const j = JSON.parse(text);
      console.log('解析成功: success=', j.success, 'data长度=', (j.data || []).length);
    } catch (e) {
      console.log('解析失败:', e.message);
    }
  } catch (e) {
    console.log('fetch 失败:', e.message);
  }

  // 测试 5：registered-locals 接口
  console.log('\n==== 5. 测试 registered-locals 接口 ====');
  try {
    const res = await fetch(`${API_BASE}/api/resource-pool/registered-locals?product=hci`);
    console.log('status:', res.status, 'content-type:', res.headers.get('content-type'));
    const text = await res.text();
    console.log('body 前 200:', text.substring(0, 200));
  } catch (e) {
    console.log('fetch 失败:', e.message);
  }
})().catch(e => { console.error(e); process.exit(1); });
