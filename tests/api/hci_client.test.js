'use strict';

// 直接测试 hci/client 的会话失效识别逻辑（不触发真实网络请求）
const https = require('https');
const { HciSession, resolveFrontUser } = require('../../Service/export_service/hci/client');

describe('hci/client _isAuthExpired 会话失效识别', () => {
  let session;

  beforeEach(() => {
    session = new HciSession('198.51.100.12', 'admin', 'pwd');
    session.loggedIn = true;
  });

  it('未登录时不判定为失效（避免误重登）', () => {
    session.loggedIn = false;
    expect(session._isAuthExpired({ status: 401 })).toBe(false);
  });

  it('HTTP 401 判定为会话失效', () => {
    expect(session._isAuthExpired({ status: 401, message: 'unauthorized' })).toBe(true);
  });

  it('中文「授权失败」判定为会话失效', () => {
    expect(session._isAuthExpired({
      success: 0, status: 401, message: '授权失败，请检查主控是否在线！'
    })).toBe(true);
  });

  it('中文「主控是否在线」判定为会话失效', () => {
    expect(session._isAuthExpired({ success: 0, message: '请检查主控是否在线' })).toBe(true);
  });

  it('英文认证关键词判定为会话失效', () => {
    expect(session._isAuthExpired({ success: 0, message: 'Login failed' })).toBe(true);
    expect(session._isAuthExpired({ success: 0, message: 'invalid csrf token' })).toBe(true);
  });

  it('重定向到登录页判定为会话失效', () => {
    expect(session._isAuthExpired({ raw: '<html>go to /login</html>' })).toBe(true);
  });

  it('普通业务失败不判定为会话失效', () => {
    expect(session._isAuthExpired({ success: 0, message: '虚拟机不存在' })).toBe(false);
    expect(session._isAuthExpired({ success: 1, data: [] })).toBe(false);
  });

  it('空响应不判定为会话失效', () => {
    expect(session._isAuthExpired(null)).toBe(false);
  });
});

describe('hci/client 端点级重登豁免', () => {
  let session;

  beforeEach(() => {
    session = new HciSession('198.51.100.12', 'admin', 'pwd');
    session.loggedIn = true;
  });

  it('未标记时不做豁免', () => {
    expect(session._matchNoAuthRetry('https://198.51.100.12/vapi/x')).toBe(false);
  });

  it('markNoAuthRetry 后按路径子串命中', () => {
    session.markNoAuthRetry('/vapi/extjs/cluster/recyclebin/vms');
    expect(session._matchNoAuthRetry('https://198.51.100.12/vapi/extjs/cluster/recyclebin/vms')).toBe(true);
    // 不误伤其它端点
    expect(session._matchNoAuthRetry('https://198.51.100.12/vapi/extjs/cluster/vms')).toBe(false);
  });

  it('markNoAuthRetry 空值忽略', () => {
    session.markNoAuthRetry('');
    session.markNoAuthRetry(null);
    expect(session._matchNoAuthRetry('https://198.51.100.12/vapi/x')).toBe(false);
  });
});

describe('hci/client resolveFrontUser 涉密判定', () => {
  const realGet = https.get;
  const responses = new Map();

  // 用假 https.get 返回登录页 HTML，避免真实网络请求
  function stubPage(ip, html, statusCode = 200) {
    responses.set(ip, { html, statusCode });
  }

  beforeEach(() => {
    responses.clear();
    https.get = (url, options, cb) => {
      const ip = new URL(url).hostname;
      const resp = responses.get(ip) || { html: '', statusCode: 200 };
      const handlers = {};
      const res = {
        statusCode: resp.statusCode,
        headers: {},
        resume: () => {},
        on: (evt, fn) => { handlers[evt] = fn; },
      };
      process.nextTick(() => {
        if (handlers.data) handlers.data(Buffer.from(resp.html));
        if (handlers.end) handlers.end();
      });
      cb(res);
      return { on: () => {}, destroy: () => {}, setTimeout: () => {} };
    };
  });

  afterEach(() => { https.get = realGet; });

  it('sm_mode=1 时选 sysadmin（忽略配置）', async () => {
    stubPage('198.51.100.122', '<script>sm_mode: "1"</script>');
    expect(await resolveFrontUser('198.51.100.122', 'admin')).toBe('sysadmin');
  });

  it('sm_mode=0 时用配置的用户名', async () => {
    stubPage('198.51.100.184', '<script>sm_mode: "0"</script>');
    expect(await resolveFrontUser('198.51.100.184', 'frontuser')).toBe('frontuser');
  });

  it('无 sm_mode 字段时用配置的用户名', async () => {
    stubPage('198.51.100.185', '<html>no sec field</html>');
    expect(await resolveFrontUser('198.51.100.185', 'admin')).toBe('admin');
  });

  it('配置为空时默认 admin', async () => {
    stubPage('198.51.100.186', '<html></html>');
    expect(await resolveFrontUser('198.51.100.186', undefined)).toBe('admin');
  });
});
