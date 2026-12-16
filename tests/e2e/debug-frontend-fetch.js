// 在 Node 环境中精确复现前端 loadResourcePoolData 的 fetch + json() 解析逻辑
// 如果这里也抛 "Unexpected token '<'"，说明是后端响应问题
// 如果不抛，说明是浏览器侧问题（缓存/代理/Service Worker）

const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

async function simulateLoadResourcePoolData(apiBase) {
  console.log(`\n--- 模拟 loadResourcePoolData (API_BASE=${apiBase}) ---`);
  try {
    const filter = { category: 'RESOURCE', 'descriptor.product': 'hci' };
    const res = await fetch(`${apiBase}/api/resource-pool/list?filter=${encodeURIComponent(JSON.stringify(filter))}`);
    console.log('HTTP', res.status, 'content-type:', res.headers.get('content-type'));

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`资源池查询失败 (HTTP ${res.status}): ${text.substring(0, 120)}`);
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      const text = await res.text().catch(() => '');
      throw new Error(`资源池返回非 JSON 响应 (content-type=${contentType}): ${text.substring(0, 120)}`);
    }
    const result = await res.json();
    if (!result.success) {
      throw new Error(result.error || '资源池查询失败');
    }
    console.log('✓ 解析成功，数据条数:', (result.data || []).length);
    return result;
  } catch (e) {
    console.log('✗ 失败:', e.message);
    return null;
  }
}

(async () => {
  // 测试 1: 127.0.0.1 (后端直连)
  await simulateLoadResourcePoolData('http://127.0.0.1');

  // 测试 2: 通过 localhost
  await simulateLoadResourcePoolData('http://localhost');

  // 测试 3: 测试一个会返回 HTML 的 URL（验证错误处理逻辑）
  console.log('\n--- 测试：访问一个会返回 HTML 的 URL ---');
  try {
    const res = await fetch('http://127.0.0.1/');
    console.log('HTTP', res.status, 'content-type:', res.headers.get('content-type'));
    const text = await res.text();
    console.log('body 前 100 字:', text.substring(0, 100));
    if (text.startsWith('<')) {
      console.log('[确认] 这是 HTML 响应，正是 "Unexpected token <" 的来源');
      console.log('[推测] 用户的浏览器可能因为某种原因拿到了 index.html 而非 API 响应');
    }
  } catch (e) {
    console.log('失败:', e.message);
  }

  // 测试 4: 测试不存在的路由
  console.log('\n--- 测试：访问不存在的 /api/resource-pool/xxx ---');
  try {
    const res = await fetch('http://127.0.0.1/api/resource-pool/nonexistent');
    console.log('HTTP', res.status, 'content-type:', res.headers.get('content-type'));
    const text = await res.text();
    console.log('body 前 100 字:', text.substring(0, 100));
    console.log('是否以 < 开头:', text.startsWith('<'));
  } catch (e) {
    console.log('失败:', e.message);
  }
})();
