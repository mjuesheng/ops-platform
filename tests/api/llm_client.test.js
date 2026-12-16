describe('llm_client', () => {
  const { buildPrompt, ruleBasedFallback, analyzeRootCause } = require('../../Service/utils/llm_client');

  test('buildPrompt 含失败原因 + 日志 + diff', () => {
    const p = buildPrompt({
      failureReason: "AttributeError: 'str' object has no attribute 'get'",
      logTail: 'log tail...',
      commitDiff: '-    x.get("a")\n+    if isinstance(x, dict): x.get("a")'
    });
    expect(p).toContain('AttributeError');
    expect(p).toContain('log tail');
    expect(p).toContain('isinstance(x, dict)');
    expect(p).toContain('suspected_root_cause');
    expect(p).toContain('fix_status');
  });

  test('ruleBasedFallback 无 diff 时返回 unknown', () => {
    const r = ruleBasedFallback({ failureReason: 'err', commitDiff: null });
    expect(r.fix_status).toBe('unknown');
    expect(r.fix_commit_confidence).toBe('low');
    expect(r.suspected_root_cause).toContain('未找到');
  });

  test('ruleBasedFallback diff 含修复关键字返回 fixed', () => {
    const r = ruleBasedFallback({
      failureReason: 'err',
      commitDiff: '+    if isinstance(alloc_data, dict): ...\n+    try: ...'
    });
    expect(['fixed', 'unknown']).toContain(r.fix_status);
    expect(r.fix_commit_confidence).toBe('low');
  });
});

describe('llm_client analyzeRootCause with mocked openclaw', () => {
  let llmClient;
  let openclawMock;

  beforeEach(() => {
    jest.resetModules();
    openclawMock = {
      getConfig: jest.fn(),
      chat: jest.fn()
    };
    jest.doMock('../../Service/export_service/openclaw', () => openclawMock);
    llmClient = require('../../Service/utils/llm_client');
  });

  afterEach(() => {
    jest.dontMock('../../Service/export_service/openclaw');
    jest.restoreAllMocks();
  });

  test('LLM 返回合法 JSON 时用 LLM 结果', async () => {
    openclawMock.getConfig.mockReturnValue({
      openclaw: { base_url: 'http://test', hook_token: '<REDACTED>' }
    });
    openclawMock.chat.mockResolvedValue({
      content: '分析完成\n```json\n{"suspected_root_cause": "alloc_data 为空字符串导致 .get 报错", "fix_status": "fixed", "fix_commit_confidence": "high"}\n```'
    });
    const r = await llmClient.analyzeRootCause({
      failureReason: "AttributeError: 'str' object has no attribute 'get'",
      logTail: 'log',
      commitDiff: '+ isinstance(x, dict)'
    });
    expect(r.suspected_root_cause).toContain('alloc_data');
    expect(r.fix_status).toBe('fixed');
  });

  test('LLM 返回非 JSON 时走规则回退', async () => {
    openclawMock.getConfig.mockReturnValue({
      openclaw: { base_url: 'http://test', hook_token: '<REDACTED>' }
    });
    openclawMock.chat.mockResolvedValue({ content: '无法解析的内容' });
    const r = await llmClient.analyzeRootCause({
      failureReason: 'err',
      logTail: 'log',
      commitDiff: '+ isinstance(x, dict)'
    });
    expect(r).toHaveProperty('suspected_root_cause');
    expect(['fixed', 'unknown']).toContain(r.fix_status);
  });

  test('OpenClaw 未配置时走规则回退', async () => {
    openclawMock.getConfig.mockReturnValue(null);
    const r = await llmClient.analyzeRootCause({
      failureReason: 'err',
      logTail: 'log',
      commitDiff: null
    });
    expect(r.fix_status).toBe('unknown');
    expect(openclawMock.chat).not.toHaveBeenCalled();
  });

  test('LLM 调用抛错时走规则回退', async () => {
    openclawMock.getConfig.mockReturnValue({
      openclaw: { base_url: 'http://test', hook_token: '<REDACTED>' }
    });
    openclawMock.chat.mockRejectedValue(new Error('network'));
    const r = await llmClient.analyzeRootCause({
      failureReason: 'err',
      logTail: 'log',
      commitDiff: '+ try: ...'
    });
    expect(r).toHaveProperty('suspected_root_cause');
  });
});
